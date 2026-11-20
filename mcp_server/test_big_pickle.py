import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import hybrid_wrapper  # noqa: E402
import provider_config  # noqa: E402


class _MockHttpResponse:
    def __init__(self, status_code: int, body=None, lines=None) -> None:
        self.status_code = status_code
        self._body = body
        self._lines = lines
        if isinstance(body, str):
            self.text = body
        elif body is not None:
            self.text = json.dumps(body)
        elif lines is not None:
            self.text = "\n".join(lines)
        else:
            self.text = ""

    def json(self):
        if isinstance(self._body, dict):
            return self._body
        return json.loads(self.text or "{}")

    def iter_lines(self):
        if self._lines is not None:
            for line in self._lines:
                yield line
        else:
            for line in self.text.splitlines():
                yield line


class TestBigPickleProvider(unittest.TestCase):
    def test_provider_config_defaults_overrides_and_registry(self) -> None:
        default_cfg = provider_config.get_big_pickle_config({})
        self.assertEqual(default_cfg["id"], "opencode/big-pickle")
        self.assertEqual(default_cfg["model"], "big-pickle")
        self.assertEqual(default_cfg["base_url"], "https://opencode.ai/zen/v1")
        self.assertEqual(default_cfg["provider"], "opencode")
        self.assertFalse(default_cfg["is_local"])
        self.assertFalse(default_cfg["is_ollama"])
        self.assertTrue(default_cfg["supports_reasoning"])
        self.assertEqual(default_cfg["context_window"], 200000)
        self.assertFalse(default_cfg["configured"])

        custom_env = {
            "BIG_PICKLE_API_KEY": "bp-secret-key",
            "BIG_PICKLE_BASE_URL": "https://custom.opencode.ai/v1/",
            "BIG_PICKLE_MODEL": "big-pickle-v2",
            "GEMINI_API_KEY": "gem-secret",
        }
        custom_cfg = provider_config.get_big_pickle_config(custom_env)
        self.assertEqual(custom_cfg["base_url"], "https://custom.opencode.ai/v1")
        self.assertEqual(custom_cfg["model"], "big-pickle-v2")
        self.assertTrue(custom_cfg["configured"])

        self.assertTrue(provider_config.is_big_pickle_model("opencode/big-pickle", custom_env))
        self.assertTrue(provider_config.is_big_pickle_model("big-pickle", custom_env))
        self.assertTrue(provider_config.is_big_pickle_model("big-pickle-v2", custom_env))
        self.assertFalse(provider_config.is_big_pickle_model("qwen2.5-coder:7b", custom_env))

        self.assertEqual(
            provider_config.resolve_big_pickle_wire_model("opencode/big-pickle", {}),
            "big-pickle",
        )
        self.assertEqual(
            provider_config.resolve_big_pickle_wire_model("big-pickle", custom_env),
            "big-pickle-v2",
        )

        registry = provider_config.get_remote_provider_registry(custom_env)
        bp_entry = next(p for p in registry if p["id"] == "opencode/big-pickle")
        self.assertEqual(bp_entry["provider"], "opencode")
        self.assertFalse(bp_entry["is_local"])
        self.assertFalse(bp_entry["is_ollama"])
        self.assertTrue(bp_entry["supports_reasoning"])
        self.assertEqual(bp_entry["context_window"], 200000)
        self.assertTrue(bp_entry["configured"])

    def test_routes_big_pickle_with_content_and_reasoning_content(self) -> None:
        mock_http = MagicMock()
        mock_http.post.return_value = _MockHttpResponse(
            200,
            body={
                "id": "chatcmpl-bp-1",
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "reasoning_content": "Checked auth module before replying.",
                            "content": "The JWT helper validates signatures via RS256.",
                        }
                    }
                ],
            },
        )

        env = {"BIG_PICKLE_API_KEY": "test-bp-key"}
        for alias in ("opencode/big-pickle", "big-pickle"):
            result = hybrid_wrapper.hybrid_llm_wrapper_with_media(
                user_input="How does auth validate tokens?",
                model_name=alias,
                env=env,
                http_client=mock_http,
                enable_fallback=False,
            )
            self.assertEqual(result["provider"], "opencode")
            self.assertEqual(result["model"], "big-pickle")
            self.assertFalse(result["is_local"])
            self.assertEqual(
                result["reasoning_content"], "Checked auth module before replying."
            )
            self.assertEqual(
                result["text"], "The JWT helper validates signatures via RS256."
            )
            self.assertEqual(result["media"], [])
            self.assertFalse(result["fallback_used"])

        called_url = mock_http.post.call_args_list[0].args[0]
        called_payload = mock_http.post.call_args_list[0].kwargs["json"]
        called_headers = mock_http.post.call_args_list[0].kwargs["headers"]
        self.assertEqual(called_url, "https://opencode.ai/zen/v1/chat/completions")
        self.assertEqual(called_payload["model"], "big-pickle")
        self.assertEqual(called_headers["Authorization"], "Bearer test-bp-key")

    def test_streaming_and_mcp_media_tool_hooks_with_big_pickle(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            (root / "assets").mkdir()
            (root / "assets" / "arch_diagram.png").write_bytes(b"\x89PNG\r\n\x1a\n")

            sse_lines = [
                'data: {"id":"stream-1","choices":[{"delta":{"reasoning_content":"Inspecting MCP media folder."}}]}',
                'data: {"id":"stream-1","choices":[{"delta":{"content":"Found your architecture diagram."}}]}',
                'data: {"id":"stream-1","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"mcp_find_media","arguments":"{\\"query\\":\\"arch\\",\\"media_type\\":\\"image\\"}"}}]}}]}',
                "data: [DONE]",
            ]
            mock_http = MagicMock()
            mock_http.post.return_value = _MockHttpResponse(200, lines=sse_lines)

            events = list(
                hybrid_wrapper.stream_hybrid_llm_wrapper(
                    user_input="Show architecture diagram",
                    workspace_path=str(root),
                    model_name="opencode/big-pickle",
                    env={"BIG_PICKLE_API_KEY": "test-bp-key"},
                    http_client=mock_http,
                    enable_fallback=False,
                )
            )

            event_types = [e["type"] for e in events]
            self.assertEqual(event_types, ["reasoning", "text", "media", "done"])
            self.assertEqual(events[0]["delta"], "Inspecting MCP media folder.")
            self.assertEqual(events[1]["delta"], "Found your architecture diagram.")
            self.assertEqual(len(events[2]["media"]), 1)
            self.assertEqual(events[2]["media"][0]["source"], "mcp")
            self.assertEqual(events[2]["media"][0]["title"], "arch_diagram.png")
            self.assertTrue(
                events[2]["media"][0]["url"].startswith("/api/mcp/media?path=")
            )

    def test_missing_api_key_rate_limit_retries_and_safe_gemini_fallback(self) -> None:
        # 1. Missing API key raises ProviderConfigurationError when fallback disabled
        with self.assertRaises(hybrid_wrapper.ProviderConfigurationError):
            hybrid_wrapper.hybrid_llm_wrapper_with_media(
                user_input="Hello",
                model_name="opencode/big-pickle",
                env={},
                enable_fallback=False,
            )

        # 2. HTTP 429 retries and raises ProviderRateLimitError when fallback disabled
        rate_limit_http = MagicMock()
        rate_limit_http.post.return_value = _MockHttpResponse(
            429,
            body={"error": {"message": "Rate limit exceeded on zen endpoint"}},
        )
        with self.assertRaises(hybrid_wrapper.ProviderRateLimitError):
            hybrid_wrapper.hybrid_llm_wrapper_with_media(
                user_input="Hello",
                model_name="opencode/big-pickle",
                env={"BIG_PICKLE_API_KEY": "bp-key"},
                http_client=rate_limit_http,
                enable_fallback=False,
                max_retries=1,
                retry_backoff_seconds=0.0,
            )
        self.assertEqual(rate_limit_http.post.call_count, 2)

        # 3. Safe fallback to Gemini when enabled & Gemini client/key available
        fallback_gemini_client = MagicMock()
        fallback_gemini_client.models.generate_content.return_value = SimpleNamespace(
            text="Recovered cleanly via Gemini fallback.",
            function_calls=[],
        )
        fallback_result = hybrid_wrapper.hybrid_llm_wrapper_with_media(
            user_input="Hello",
            model_name="opencode/big-pickle",
            env={"BIG_PICKLE_API_KEY": "bp-key", "GEMINI_API_KEY": "gem-key"},
            http_client=rate_limit_http,
            client=fallback_gemini_client,
            enable_fallback=True,
            max_retries=0,
            retry_backoff_seconds=0.0,
        )
        self.assertTrue(fallback_result["fallback_used"])
        self.assertEqual(fallback_result["fallback_from"], "opencode/big-pickle")
        self.assertEqual(fallback_result["provider"], "google")
        self.assertEqual(
            fallback_result["text"], "Recovered cleanly via Gemini fallback."
        )


if __name__ == "__main__":
    unittest.main()
