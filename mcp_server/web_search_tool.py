"""
Async Web Search & Page-Extraction Tool (`web_search_tool.py`)

Connects a FastAPI / Python LLM backend to the Cloudflare Worker Search & Reader Proxy:
  - `/search?q=<query>&limit=5` (strict 5.0s timeout)
  - `/read?url=<target_url>` (strict 8.0s timeout per URL, executed concurrently via asyncio.gather)

Provides:
  1. Async search & concurrent Markdown extraction (`search_and_extract`)
  2. Structured context formatting with citations `[1] Title - URL` (`format_web_context`)
  3. Function-calling schemas for BOTH Gemini (`google-genai` SDK) and OpenAI / Qwen formats
  4. Optional FastAPI router factory (`create_web_search_router`)
"""

from __future__ import annotations

import asyncio
import os
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional

import httpx

SEARCH_TIMEOUT_SECONDS = 5.0
READ_TIMEOUT_SECONDS = 8.0
DEFAULT_SEARCH_LIMIT = 5
DEFAULT_READ_TOP_K = 3
DEFAULT_MAX_CHARS_PER_PAGE = 6000


class WebSearchToolError(RuntimeError):
    """Raised when the Cloudflare Worker search proxy is misconfigured or unreachable."""

    def __init__(self, message: str, *, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class WebSearchConfig:
    worker_url: str
    api_key: str
    search_timeout_seconds: float = SEARCH_TIMEOUT_SECONDS
    read_timeout_seconds: float = READ_TIMEOUT_SECONDS

    @classmethod
    def from_env(cls, env: Optional[Mapping[str, str]] = None) -> "WebSearchConfig":
        source = env if env is not None else os.environ
        worker_url = str(
            source.get("WEB_SEARCH_WORKER_URL") or source.get("CF_WORKER_URL") or ""
        ).strip().rstrip("/")
        api_key = str(
            source.get("WEB_SEARCH_WORKER_API_KEY") or source.get("CF_WORKER_API_KEY") or ""
        ).strip()

        if not worker_url:
            raise WebSearchToolError(
                "WEB_SEARCH_WORKER_URL is not configured in environment.",
                status_code=503,
            )
        if not api_key:
            raise WebSearchToolError(
                "WEB_SEARCH_WORKER_API_KEY is not configured in environment.",
                status_code=503,
            )

        return cls(worker_url=worker_url, api_key=api_key)


@dataclass
class SearchResultItem:
    title: str
    url: str
    snippet: str = ""
    markdown: Optional[str] = None
    extraction_method: Optional[str] = None
    extraction_error: Optional[str] = None


@dataclass
class WebSearchBundle:
    query: str
    provider: str
    results: list[SearchResultItem] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "query": self.query,
            "provider": self.provider,
            "results": [
                {
                    "index": idx,
                    "title": item.title,
                    "url": item.url,
                    "snippet": item.snippet,
                    "markdown": item.markdown,
                    "extraction_method": item.extraction_method,
                    "extraction_error": item.extraction_error,
                }
                for idx, item in enumerate(self.results, start=1)
            ],
        }


def _auth_headers(api_key: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {api_key}",
        "Accept": "application/json",
    }


async def search_worker_web(
    query: str,
    *,
    limit: int = DEFAULT_SEARCH_LIMIT,
    config: Optional[WebSearchConfig] = None,
    client: Optional[httpx.AsyncClient] = None,
) -> tuple[str, list[SearchResultItem]]:
    """
    Calls Cloudflare Worker `GET /search?q=<query>&limit=<limit>` with a strict 5s timeout.
    """
    clean_query = query.strip()
    if not clean_query:
        raise WebSearchToolError("Search query cannot be empty.", status_code=400)

    cfg = config or WebSearchConfig.from_env()
    clamped_limit = max(1, min(limit, 15))
    timeout = httpx.Timeout(cfg.search_timeout_seconds)

    async def _do_request(active_client: httpx.AsyncClient) -> httpx.Response:
        return await active_client.get(
            f"{cfg.worker_url}/search",
            params={"q": clean_query, "limit": clamped_limit},
            headers=_auth_headers(cfg.api_key),
            timeout=timeout,
        )

    try:
        if client is not None:
            resp = await _do_request(client)
        else:
            async with httpx.AsyncClient(timeout=timeout) as owned_client:
                resp = await _do_request(owned_client)
    except httpx.TimeoutException as exc:
        raise WebSearchToolError(
            f"Web search timed out after {cfg.search_timeout_seconds:.0f}s.",
            status_code=504,
        ) from exc
    except httpx.HTTPError as exc:
        raise WebSearchToolError(
            f"Failed to contact web search worker: {exc}",
            status_code=502,
        ) from exc

    if resp.status_code >= 400:
        detail = _extract_worker_error(resp)
        raise WebSearchToolError(detail, status_code=resp.status_code)

    payload = resp.json()
    provider = str(payload.get("provider") or "unknown")
    items = [
        SearchResultItem(
            title=str(raw.get("title") or raw.get("url") or "Untitled").strip(),
            url=str(raw.get("url") or "").strip(),
            snippet=str(raw.get("snippet") or "").strip(),
        )
        for raw in (payload.get("results") or [])
        if isinstance(raw, dict) and str(raw.get("url") or "").strip()
    ]
    return provider, items


async def read_worker_url(
    url: str,
    *,
    max_chars: int = DEFAULT_MAX_CHARS_PER_PAGE,
    config: Optional[WebSearchConfig] = None,
    client: Optional[httpx.AsyncClient] = None,
) -> dict[str, Any]:
    """
    Calls Cloudflare Worker `GET /read?url=<url>` with a strict 8s timeout.
    """
    cfg = config or WebSearchConfig.from_env()
    timeout = httpx.Timeout(cfg.read_timeout_seconds)

    async def _do_request(active_client: httpx.AsyncClient) -> httpx.Response:
        return await active_client.get(
            f"{cfg.worker_url}/read",
            params={"url": url, "max_chars": max_chars},
            headers=_auth_headers(cfg.api_key),
            timeout=timeout,
        )

    try:
        if client is not None:
            resp = await _do_request(client)
        else:
            async with httpx.AsyncClient(timeout=timeout) as owned_client:
                resp = await _do_request(owned_client)
    except httpx.TimeoutException as exc:
        raise WebSearchToolError(
            f"Page extraction timed out after {cfg.read_timeout_seconds:.0f}s.",
            status_code=504,
        ) from exc
    except httpx.HTTPError as exc:
        raise WebSearchToolError(
            f"Failed to fetch extracted page: {exc}",
            status_code=502,
        ) from exc

    if resp.status_code >= 400:
        raise WebSearchToolError(_extract_worker_error(resp), status_code=resp.status_code)

    return dict(resp.json())


async def search_and_extract(
    query: str,
    *,
    search_limit: int = DEFAULT_SEARCH_LIMIT,
    read_top_k: int = DEFAULT_READ_TOP_K,
    max_chars_per_page: int = DEFAULT_MAX_CHARS_PER_PAGE,
    config: Optional[WebSearchConfig] = None,
    client: Optional[httpx.AsyncClient] = None,
) -> WebSearchBundle:
    """
    1. Searches the query via Worker `/search` (5s timeout).
    2. Concurrently fetches Markdown for the top `read_top_k` (default 3) URLs
       via `asyncio.gather(..., return_exceptions=True)` calling `/read` (8s timeout each).
    """
    cfg = config or WebSearchConfig.from_env()

    async def _run(active_client: httpx.AsyncClient) -> WebSearchBundle:
        provider, items = await search_worker_web(
            query,
            limit=search_limit,
            config=cfg,
            client=active_client,
        )
        targets = items[: max(0, read_top_k)]
        if targets:
            reads = await asyncio.gather(
                *(
                    read_worker_url(
                        item.url,
                        max_chars=max_chars_per_page,
                        config=cfg,
                        client=active_client,
                    )
                    for item in targets
                ),
                return_exceptions=True,
            )
            for item, outcome in zip(targets, reads):
                if isinstance(outcome, Exception):
                    item.extraction_error = str(outcome)
                else:
                    md = str(outcome.get("markdown") or "").strip()
                    item.markdown = md or None
                    item.extraction_method = str(outcome.get("method") or "worker")
                    if outcome.get("title") and item.title == item.url:
                        item.title = str(outcome["title"]).strip()
        return WebSearchBundle(query=query.strip(), provider=provider, results=items)

    if client is not None:
        return await _run(client)

    async with httpx.AsyncClient() as owned_client:
        return await _run(owned_client)


def format_web_context(bundle: WebSearchBundle) -> str:
    """
    Formats search + extracted Markdown into a structured prompt context block
    with numbered citations `[1] Title - URL`.
    """
    if not bundle.results:
        return (
            f"### Live Web Search Context\n"
            f"Query: {bundle.query}\n"
            f"No web results were returned."
        )

    sections: list[str] = [
        f"### Live Web Search Context (Query: \"{bundle.query}\" | Provider: {bundle.provider})",
        "Cite sources inline using `[n]` matching the numbered references below.",
        "",
        "#### Sources",
    ]
    for idx, item in enumerate(bundle.results, start=1):
        sections.append(f"[{idx}] {item.title} - {item.url}")

    sections.append("")
    sections.append("#### Extracted Page Content")
    for idx, item in enumerate(bundle.results, start=1):
        sections.append(f"---")
        sections.append(f"[{idx}] {item.title} - {item.url}")
        if item.snippet:
            sections.append(f"Snippet: {item.snippet}")
        if item.markdown:
            sections.append(f"\n{item.markdown}")
        elif item.extraction_error:
            sections.append(f"(Full page extraction unavailable: {item.extraction_error})")

    return "\n".join(sections).strip()


def _extract_worker_error(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        if isinstance(data, dict) and data.get("error"):
            return str(data["error"])
    except Exception:
        pass
    return f"Worker returned HTTP {resp.status_code}."


# ---------------------------------------------------------------------------
# Tool-Calling Definitions (Gemini `google-genai` + OpenAI / Qwen compatible)
# ---------------------------------------------------------------------------

WEB_SEARCH_TOOL_NAME = "web_search"
WEB_SEARCH_TOOL_DESCRIPTION = (
    "Search the live web for real-time information, documentation, pricing, releases, or news, "
    "and automatically extract clean Markdown from the top 3 matching pages with source citations."
)
WEB_SEARCH_PARAMETERS_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "query": {
            "type": "string",
            "description": "Concise search query to look up on the live web.",
        },
        "limit": {
            "type": "integer",
            "description": "Maximum number of search results to return (1-10, default 5).",
            "minimum": 1,
            "maximum": 10,
        },
        "read_top_k": {
            "type": "integer",
            "description": "How many top result URLs to extract full Markdown from concurrently (default 3).",
            "minimum": 1,
            "maximum": 5,
        },
    },
    "required": ["query"],
}

OPENAI_WEB_SEARCH_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": WEB_SEARCH_TOOL_NAME,
        "description": WEB_SEARCH_TOOL_DESCRIPTION,
        "parameters": WEB_SEARCH_PARAMETERS_JSON_SCHEMA,
    },
}

GEMINI_WEB_SEARCH_DECLARATION_DICT: dict[str, Any] = {
    "name": WEB_SEARCH_TOOL_NAME,
    "description": WEB_SEARCH_TOOL_DESCRIPTION,
    "parameters": {
        "type": "OBJECT",
        "properties": {
            "query": {
                "type": "STRING",
                "description": WEB_SEARCH_PARAMETERS_JSON_SCHEMA["properties"]["query"]["description"],
            },
            "limit": {
                "type": "INTEGER",
                "description": WEB_SEARCH_PARAMETERS_JSON_SCHEMA["properties"]["limit"]["description"],
            },
            "read_top_k": {
                "type": "INTEGER",
                "description": WEB_SEARCH_PARAMETERS_JSON_SCHEMA["properties"]["read_top_k"]["description"],
            },
        },
        "required": ["query"],
    },
}


def get_openai_web_search_tools() -> list[dict[str, Any]]:
    """Returns OpenAI / Qwen / Ollama / OpenRouter compatible `tools` list."""
    return [OPENAI_WEB_SEARCH_TOOL]


def get_gemini_web_search_tool() -> Any:
    """
    Returns a `google.genai.types.Tool` object when `google-genai` is installed,
    or the equivalent dict declaration for REST payloads.
    """
    try:
        from google.genai import types as genai_types

        declaration = genai_types.FunctionDeclaration(
            name=WEB_SEARCH_TOOL_NAME,
            description=WEB_SEARCH_TOOL_DESCRIPTION,
            parameters=genai_types.Schema(
                type=genai_types.Type.OBJECT,
                properties={
                    "query": genai_types.Schema(
                        type=genai_types.Type.STRING,
                        description=WEB_SEARCH_PARAMETERS_JSON_SCHEMA["properties"]["query"]["description"],
                    ),
                    "limit": genai_types.Schema(
                        type=genai_types.Type.INTEGER,
                        description=WEB_SEARCH_PARAMETERS_JSON_SCHEMA["properties"]["limit"]["description"],
                    ),
                    "read_top_k": genai_types.Schema(
                        type=genai_types.Type.INTEGER,
                        description=WEB_SEARCH_PARAMETERS_JSON_SCHEMA["properties"]["read_top_k"]["description"],
                    ),
                },
                required=["query"],
            ),
        )
        return genai_types.Tool(function_declarations=[declaration])
    except ImportError:
        return {"function_declarations": [GEMINI_WEB_SEARCH_DECLARATION_DICT]}


async def execute_web_search_tool(
    arguments: Mapping[str, Any],
    *,
    config: Optional[WebSearchConfig] = None,
    client: Optional[httpx.AsyncClient] = None,
) -> dict[str, Any]:
    """
    Unified tool-call handler invoked by Gemini, OpenAI, or Qwen tool dispatchers.
    Returns both the structured results list and formatted LLM `context_block`.
    """
    query = str(arguments.get("query") or "").strip()
    limit = int(arguments.get("limit") or DEFAULT_SEARCH_LIMIT)
    read_top_k = int(arguments.get("read_top_k") or DEFAULT_READ_TOP_K)

    bundle = await search_and_extract(
        query,
        search_limit=limit,
        read_top_k=read_top_k,
        config=config,
        client=client,
    )
    return {
        "context_block": format_web_context(bundle),
        **bundle.to_dict(),
    }


def create_web_search_router() -> Any:
    """
    Optional FastAPI router exposing `GET /api/web-search?q=...` for your backend.
    """
    from fastapi import APIRouter, HTTPException, Query

    router = APIRouter(prefix="/api", tags=["web-search"])

    @router.get("/web-search")
    async def web_search_endpoint(
        q: str = Query(..., min_length=1, description="Web search query"),
        limit: int = Query(DEFAULT_SEARCH_LIMIT, ge=1, le=10),
        read_top_k: int = Query(DEFAULT_READ_TOP_K, ge=0, le=5),
    ) -> dict[str, Any]:
        try:
            return await execute_web_search_tool(
                {"query": q, "limit": limit, "read_top_k": read_top_k}
            )
        except WebSearchToolError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    return router
