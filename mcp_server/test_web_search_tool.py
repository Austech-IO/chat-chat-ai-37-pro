import asyncio
import json
import sys
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlencode

MCP_DIR = Path(__file__).resolve().parent
if str(MCP_DIR) not in sys.path:
    sys.path.insert(0, str(MCP_DIR))

try:
    import httpx  # type: ignore[import-not-found]
except ImportError:  # pragma: no cover - stdlib-only sandbox shim for testing
    httpx = types.ModuleType("httpx")

    class HTTPError(Exception):
        pass

    class TimeoutException(HTTPError):
        pass

    class ReadTimeout(TimeoutException):
        def __init__(self, message: str, *, request: object = None) -> None:
            super().__init__(message)
            self.request = request

    class Timeout:
        def __init__(self, timeout: float) -> None:
            self.timeout = timeout

    class _QueryParams:
        def __init__(self, params: dict[str, object] | None = None) -> None:
            self._data = {str(k): str(v) for k, v in (params or {}).items()}

        def get(self, key: str, default: str | None = None) -> str | None:
            return self._data.get(key, default)

        def __str__(self) -> str:
            return urlencode(self._data)

    class Request:
        def __init__(
            self,
            method: str,
            url: str,
            *,
            params: dict[str, object] | None = None,
            headers: dict[str, str] | None = None,
        ) -> None:
            from urllib.parse import urlparse

            parsed = urlparse(url)
            self.method = method
            self.headers = headers or {}
            self.url = SimpleNamespace(
                path=parsed.path,
                params=_QueryParams(params),
                raw=url,
            )

    class Response:
        def __init__(
            self,
            status_code: int,
            *,
            json: object = None,
            text: str = "",
        ) -> None:
            self.status_code = status_code
            self._json = json
            self.text = text if text else (json_dumps(json) if json is not None else "")

        def json(self) -> object:
            return self._json

    def json_dumps(obj: object) -> str:
        return json.dumps(obj)

    class MockTransport:
        def __init__(self, handler: object) -> None:
            self.handler = handler

    class AsyncClient:
        def __init__(
            self,
            *,
            transport: MockTransport | None = None,
            timeout: Timeout | None = None,
        ) -> None:
            self.transport = transport
            self.timeout = timeout

        async def __aenter__(self) -> "AsyncClient":
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def get(
            self,
            url: str,
            *,
            params: dict[str, object] | None = None,
            headers: dict[str, str] | None = None,
            timeout: Timeout | None = None,
        ) -> Response:
            assert self.transport is not None
            req = Request("GET", url, params=params, headers=headers)
            return await self.transport.handler(req)  # type: ignore[misc]

    httpx.HTTPError = HTTPError  # type: ignore[attr-defined]
    httpx.TimeoutException = TimeoutException  # type: ignore[attr-defined]
    httpx.ReadTimeout = ReadTimeout  # type: ignore[attr-defined]
    httpx.Timeout = Timeout  # type: ignore[attr-defined]
    httpx.Request = Request  # type: ignore[attr-defined]
    httpx.Response = Response  # type: ignore[attr-defined]
    httpx.MockTransport = MockTransport  # type: ignore[attr-defined]
    httpx.AsyncClient = AsyncClient  # type: ignore[attr-defined]
    sys.modules["httpx"] = httpx

from web_search_tool import (  # noqa: E402
    GEMINI_WEB_SEARCH_DECLARATION_DICT,
    OPENAI_WEB_SEARCH_TOOL,
    READ_TIMEOUT_SECONDS,
    SEARCH_TIMEOUT_SECONDS,
    WebSearchConfig,
    WebSearchToolError,
    execute_web_search_tool,
    get_gemini_web_search_tool,
    get_openai_web_search_tools,
    search_and_extract,
)


class WebSearchToolTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.config = WebSearchConfig(
            worker_url="https://search-proxy.example.workers.dev",
            api_key="test-worker-secret",
        )

    def test_missing_env_raises_structured_error(self) -> None:
        with self.assertRaises(WebSearchToolError) as ctx:
            WebSearchConfig.from_env({})
        self.assertEqual(ctx.exception.status_code, 503)

    def test_timeout_constants_match_contract(self) -> None:
        self.assertEqual(SEARCH_TIMEOUT_SECONDS, 5.0)
        self.assertEqual(READ_TIMEOUT_SECONDS, 8.0)

    def test_tool_schemas_support_gemini_and_openai_qwen(self) -> None:
        openai_tools = get_openai_web_search_tools()
        self.assertEqual(openai_tools[0], OPENAI_WEB_SEARCH_TOOL)
        self.assertEqual(openai_tools[0]["function"]["name"], "web_search")
        self.assertIn("query", openai_tools[0]["function"]["parameters"]["properties"])

        gemini_tool = get_gemini_web_search_tool()
        if isinstance(gemini_tool, dict):
            self.assertEqual(
                gemini_tool["function_declarations"][0],
                GEMINI_WEB_SEARCH_DECLARATION_DICT,
            )
        else:
            declarations = getattr(gemini_tool, "function_declarations", [])
            self.assertEqual(len(declarations), 1)
            self.assertEqual(declarations[0].name, "web_search")

    async def test_search_and_extract_concurrently_reads_top_3_and_formats_citations(self) -> None:
        recorded_requests: list[tuple[str, str, str]] = []

        async def handler(request: httpx.Request) -> httpx.Response:
            auth = request.headers.get("Authorization", "")
            recorded_requests.append((request.url.path, str(request.url.params), auth))

            if request.url.path == "/search":
                self.assertEqual(auth, "Bearer test-worker-secret")
                return httpx.Response(
                    200,
                    json={
                        "ok": True,
                        "query": "python asyncio gather",
                        "provider": "duckduckgo-html",
                        "count": 4,
                        "results": [
                            {
                                "title": "Asyncio Docs",
                                "url": "https://docs.python.org/3/library/asyncio-task.html",
                                "snippet": "Run awaitables concurrently.",
                            },
                            {
                                "title": "Real Python Asyncio",
                                "url": "https://realpython.com/async-io-python/",
                                "snippet": "Complete guide to async IO.",
                            },
                            {
                                "title": "Slow Site",
                                "url": "https://slow.example.com/article",
                                "snippet": "Should degrade cleanly on timeout.",
                            },
                            {
                                "title": "Fourth Result",
                                "url": "https://fourth.example.com",
                                "snippet": "Not read when read_top_k=3.",
                            },
                        ],
                    },
                )

            if request.url.path == "/read":
                target = request.url.params.get("url", "")
                if "docs.python.org" in target:
                    await asyncio.sleep(0.01)
                    return httpx.Response(
                        200,
                        json={
                            "ok": True,
                            "url": target,
                            "title": "Asyncio Docs",
                            "method": "direct-html",
                            "markdown": "# asyncio.gather\n\nRuns awaitable objects concurrently.",
                        },
                    )
                if "realpython.com" in target:
                    await asyncio.sleep(0.01)
                    return httpx.Response(
                        200,
                        json={
                            "ok": True,
                            "url": target,
                            "title": "Real Python Asyncio",
                            "method": "jina-reader",
                            "markdown": "# Async IO\n\nUse `asyncio.gather()` for fan-out.",
                        },
                    )
                if "slow.example.com" in target:
                    raise httpx.ReadTimeout("Simulated 8s read timeout", request=request)

            return httpx.Response(404, json={"ok": False, "error": "Not found"})

        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as client:
            payload = await execute_web_search_tool(
                {"query": "python asyncio gather", "limit": 5, "read_top_k": 3},
                config=self.config,
                client=client,
            )

        read_calls = [r for r in recorded_requests if r[0] == "/read"]
        self.assertEqual(len(read_calls), 3)
        self.assertEqual(len(payload["results"]), 4)
        self.assertIn("asyncio.gather", payload["results"][0]["markdown"])
        self.assertEqual(payload["results"][1]["extraction_method"], "jina-reader")
        self.assertIn("timed out", payload["results"][2]["extraction_error"].lower())
        self.assertIsNone(payload["results"][3]["markdown"])

        ctx = payload["context_block"]
        self.assertIn("[1] Asyncio Docs - https://docs.python.org/3/library/asyncio-task.html", ctx)
        self.assertIn("[2] Real Python Asyncio - https://realpython.com/async-io-python/", ctx)
        self.assertIn("[3] Slow Site - https://slow.example.com/article", ctx)
        self.assertIn("Runs awaitable objects concurrently.", ctx)

    async def test_search_auth_error_surfaces_cleanly(self) -> None:
        async def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(401, json={"ok": False, "error": "Invalid Bearer API key."})

        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport) as client:
            with self.assertRaises(WebSearchToolError) as ctx:
                await search_and_extract("test query", config=self.config, client=client)
        self.assertEqual(ctx.exception.status_code, 401)
        self.assertIn("Invalid Bearer API key", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
