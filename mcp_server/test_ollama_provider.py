import json
import sys
import tempfile
import unittest
from pathlib import Path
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


class TestOllamaProvider(unittest.TestCase):
    def setUp(self) -> None:
        hybrid_wrapper.clear_ollama_models_cache()

    def test_ollama_config_defaults_wsl_bridge_and_classification(self) -> None:
        cfg = provider_config.get_ollama_config({})
        self.assertEqual(cfg["base_url"], "http://localhost:11434")
        self.assertEqual(cfg["default_model"], "qwen3.5:4b")
        self.assertEqual(cfg["embed_model"], "nomic-embed-text:latest")
        self.assertEqual(cfg["timeout_seconds"], 120.0)
        self.assertTrue(cfg["is_local"])
        self.assertTrue(cfg["is_ollama"])
        self.assertIn("qwen3.5:4b", cfg["chat_models"])
        self.assertIn("gemma3:4b", cfg["chat_models"])
        self.assertIn("qwen2.5-coder:7b", cfg["chat_models"])
        self.assertIn("llama3.2:3b", cfg["chat_models"])
        self.assertIn("glm-5.3-flash:cloud", cfg["chat_models"])
        self.assertNotIn("nomic-embed-text:latest", cfg["chat_models"])

        # WSL host bridge fallback when OLLAMA_BASE_URL is omitted
        wsl_cfg = provider_config.get_ollama_config({"WSL_HOST_IP": "172.24.80.1"})
        self.assertEqual(wsl_cfg["base_url"], "http://172.24.80.1:11434")

        custom_cfg = provider_config.get_ollama_config(
            {
                "OLLAMA_BASE_URL": "http://127.0.0.1:11435/",
                "OLLAMA_DEFAULT_MODEL": "gemma3:4b",
                "OLLAMA_EMBED_MODEL": "nomic-embed-text:latest",
                "OLLAMA_TIMEOUT": "180",
            }
        )
        self.assertEqual(custom_cfg["base_url"], "http://127.0.0.1:11435")
        self.assertEqual(custom_cfg["default_model"], "gemma3:4b")
        self.assertEqual(custom_cfg["timeout_seconds"], 180.0)

        # Metadata classification: remote vs local Ollama vs embedding-only
        chat_meta = provider_config.build_ollama_model_metadata("qwen3.5:4b")
        self.assertEqual(chat_meta["provider"], "ollama")
        self.assertTrue(chat_meta["is_local"])
        self.assertTrue(chat_meta["is_ollama"])
        self.assertFalse(chat_meta["is_embedding_only"])
        self.assertTrue(chat_meta["supports_chat"])

        embed_meta = provider_config.build_ollama_model_metadata("nomic-embed-text:latest")
        self.assertEqual(embed_meta["provider"], "ollama")
        self.assertTrue(embed_meta["is_local"])
        self.assertTrue(embed_meta["is_embedding_only"])
        self.assertFalse(embed_meta["supports_chat"])
        self.assertTrue(embed_meta["supports_embeddings"])

        # Remote provider registry must still exclude Ollama
        remote = provider_config.get_remote_provider_registry({})
        self.assertFalse(any(p["provider"] == "ollama" for p in remote))

    def test_list_ollama_models_discovers_api_tags_and_separates_embeddings(self) -> None:
        mock_http = MagicMock()
        mock_http.get.return_value = _MockHttpResponse(
            200,
            body={
                "models": [
                    {"name": "qwen3.5:4b", "size": 2500000000},
                    {"name": "gemma3:4b", "size": 2600000000},
                    {"name": "custom-coder:14b", "size": 8000000000},
                    {
                        "name": "nomic-embed-text:latest",
                        "size": 274000000,
                        "details": {"family": "nomic-bert"},
                    },
                ]
            },
        )

        res = hybrid_wrapper.list_ollama_models(
            force_refresh=True,
            http_client=mock_http,
        )
        self.assertTrue(res["online"])
        self.assertFalse(res["fallback_to_defaults"])
        chat_names = [m["model"] for m in res["models"]]
        embed_names = [m["model"] for m in res["embedding_models"]]
        self.assertEqual(chat_names, ["qwen3.5:4b", "gemma3:4b", "custom-coder:14b"])
        self.assertEqual(embed_names, ["nomic-embed-text:latest"])
        self.assertTrue(all(m["provider"] == "ollama" and m["is_local"] for m in res["models"]))

    def test_non_streaming_and_streaming_chat_via_hybrid_wrapper(self) -> None:
        # 1. Non-streaming /api/chat via hybrid_llm_wrapper_with_media
        sync_http = MagicMock()
        sync_http.post.return_value = _MockHttpResponse(
            200,
            body={
                "model": "qwen3.5:4b",
                "message": {
                    "role": "assistant",
                    "thinking": "Reviewing local function signature.",
                    "content": "Local Qwen 3.5 response ready.",
                },
                "done": True,
            },
        )

        sync_result = hybrid_wrapper.hybrid_llm_wrapper_with_media(
            user_input="Explain verifyJwt",
            model_name="ollama/qwen3.5:4b",
            http_client=sync_http,
            enable_fallback=False,
        )
        self.assertEqual(sync_result["provider"], "ollama")
        self.assertEqual(sync_result["model"], "qwen3.5:4b")
        self.assertTrue(sync_result["is_local"])
        self.assertEqual(sync_result["reasoning_content"], "Reviewing local function signature.")
        self.assertEqual(sync_result["text"], "Local Qwen 3.5 response ready.")
        self.assertEqual(sync_result["media"], [])

        called_url = sync_http.post.call_args.args[0]
        called_payload = sync_http.post.call_args.kwargs["json"]
        self.assertEqual(called_url, "http://localhost:11434/api/chat")
        self.assertEqual(called_payload["model"], "qwen3.5:4b")
        self.assertFalse(called_payload["stream"])

        # 2. Streaming /api/chat with NDJSON chunks + MCP media tool_calls
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            (root / "assets").mkdir()
            (root / "assets" / "topology.png").write_bytes(b"\x89PNG\r\n\x1a\n")

            ndjson_lines = [
                json.dumps(
                    {
                        "model": "qwen2.5-coder:7b",
                        "message": {"role": "assistant", "thinking": "Scanning local assets."},
                        "done": False,
                    }
                ),
                json.dumps(
                    {
                        "model": "qwen2.5-coder:7b",
                        "message": {"role": "assistant", "content": "Attached "},
                        "done": False,
                    }
                ),
                json.dumps(
                    {
                        "model": "qwen2.5-coder:7b",
                        "message": {
                            "role": "assistant",
                            "content": "topology.",
                            "tool_calls": [
                                {
                                    "function": {
                                        "name": "mcp_find_media",
                                        "arguments": {"query": "topology", "media_type": "image"},
                                    }
                                }
                            ],
                        },
                        "done": True,
                    }
                ),
            ]
            stream_http = MagicMock()
            stream_http.post.return_value = _MockHttpResponse(200, lines=ndjson_lines)

            events = list(
                hybrid_wrapper.stream_hybrid_llm_wrapper(
                    user_input="Show topology diagram",
                    workspace_path=str(root),
                    model_name="qwen2.5-coder:7b",
                    http_client=stream_http,
                    enable_fallback=False,
                )
            )
            self.assertEqual(
                [e["type"] for e in events],
                ["reasoning", "text", "text", "media", "done"],
            )
            self.assertEqual(events[0]["delta"], "Scanning local assets.")
            self.assertEqual(events[1]["delta"] + events[2]["delta"], "Attached topology.")
            self.assertEqual(events[3]["media"][0]["source"], "mcp")
            self.assertEqual(events[3]["media"][0]["title"], "topology.png")
            self.assertTrue(events[4]["result"]["is_local"])

    def test_rejects_embedding_only_models_for_chat_and_supports_embedding_helper(self) -> None:
        for bad_model in ("nomic-embed-text:latest", "ollama/nomic-embed-text:latest"):
            with self.assertRaises(hybrid_wrapper.ProviderValidationError) as ctx:
                hybrid_wrapper.hybrid_llm_wrapper_with_media(
                    user_input="Hello?",
                    model_name=bad_model,
                    enable_fallback=True,
                )
            self.assertEqual(ctx.exception.status, 400)
            self.assertEqual(ctx.exception.code, "OLLAMA_EMBEDDING_MODEL_UNSUPPORTED")

            with self.assertRaises(hybrid_wrapper.ProviderValidationError):
                list(
                    hybrid_wrapper.stream_hybrid_llm_wrapper(
                        user_input="Hello?",
                        model_name=bad_model,
                    )
                )

        # Dedicated embedding helper routes cleanly to /api/embed (and falls back to /api/embeddings on 404)
        embed_http = MagicMock()
        embed_http.post.return_value = _MockHttpResponse(
            200,
            body={"model": "nomic-embed-text:latest", "embeddings": [[0.1, 0.2, 0.3]]},
        )
        emb_res = hybrid_wrapper.generate_ollama_embedding(
            "MCP working sparks",
            http_client=embed_http,
        )
        self.assertEqual(emb_res["provider"], "ollama")
        self.assertEqual(emb_res["model"], "nomic-embed-text:latest")
        self.assertTrue(emb_res["is_local"])
        self.assertEqual(emb_res["embeddings"], [[0.1, 0.2, 0.3]])

    def test_graceful_handling_when_ollama_unreachable_and_remote_to_local_fallback(self) -> None:
        down_http = MagicMock()
        down_http.get.side_effect = ConnectionRefusedError("Connection refused")
        down_http.post.side_effect = ConnectionRefusedError("Connection refused")

        # 1. Discovery gracefully falls back to configured defaults with online=False
        tags = hybrid_wrapper.list_ollama_models(force_refresh=True, http_client=down_http)
        self.assertFalse(tags["online"])
        self.assertTrue(tags["fallback_to_defaults"])
        self.assertIn("ollama serve", tags["error"])
        self.assertTrue(any(m["model"] == "qwen3.5:4b" for m in tags["models"]))

        # 2. Chat raises clear 503 ProviderUpstreamError instructing user to run ollama serve
        with self.assertRaises(hybrid_wrapper.ProviderUpstreamError) as ctx:
            hybrid_wrapper.hybrid_llm_wrapper_with_media(
                user_input="Hi",
                model_name="ollama/qwen3.5:4b",
                http_client=down_http,
                enable_fallback=False,
            )
        self.assertEqual(ctx.exception.status, 503)
        self.assertIn("ollama serve", str(ctx.exception))

        # 3. Remote opencode/big-pickle failure/zero-credit falls back cleanly to local Ollama when requested
        fallback_http = MagicMock()
        fallback_http.post.side_effect = [
            _MockHttpResponse(429, body={"error": {"message": "Insufficient credits / rate limit"}}),
            _MockHttpResponse(
                200,
                body={
                    "model": "qwen3.5:4b",
                    "message": {"role": "assistant", "content": "Answered locally via Ollama fallback."},
                    "done": True,
                },
            ),
        ]
        fb_result = hybrid_wrapper.hybrid_llm_wrapper_with_media(
            user_input="Summarize module",
            model_name="opencode/big-pickle",
            env={"BIG_PICKLE_API_KEY": "bp-key"},
            http_client=fallback_http,
            fallback_model="ollama/qwen3.5:4b",
            enable_fallback=True,
            max_retries=0,
            retry_backoff_seconds=0.0,
        )
        self.assertTrue(fb_result["fallback_used"])
        self.assertEqual(fb_result["provider"], "ollama")
        self.assertTrue(fb_result["is_local"])
        self.assertEqual(fb_result["text"], "Answered locally via Ollama fallback.")


if __name__ == "__main__":
    unittest.main()
