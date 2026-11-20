import base64
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import filesystem_mcp  # noqa: E402
import hybrid_wrapper  # noqa: E402


class TestHybridMcpMedia(unittest.TestCase):
    def test_mcp_find_media_discovers_allowed_assets_and_blocks_ignored_dirs(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            (root / "assets").mkdir()
            (root / "node_modules" / "pkg").mkdir(parents=True)
            (root / ".git").mkdir()

            (root / "assets" / "architecture_diagram.png").write_bytes(b"\x89PNG\r\n\x1a\n")
            (root / "assets" / "demo_clip.mp4").write_bytes(b"\x00\x00\x00\x18ftypmp42")
            (root / "assets" / "notes.md").write_text("not media", encoding="utf-8")
            (root / "node_modules" / "pkg" / "hidden_logo.png").write_bytes(b"ignored")
            (root / ".git" / "secret.png").write_bytes(b"ignored")

            all_media = filesystem_mcp.mcp_find_media(
                path=str(root),
                query="",
                base_root=str(root),
            )
            urls = [item["url"] for item in all_media]
            titles = [item["title"] for item in all_media]

            self.assertEqual(len(all_media), 2)
            self.assertIn("architecture_diagram.png", titles)
            self.assertIn("demo_clip.mp4", titles)
            self.assertTrue(all(item["source"] == "mcp" for item in all_media))
            self.assertTrue(all(url.startswith("/api/mcp/media?path=") for url in urls))
            self.assertFalse(any("hidden_logo" in t for t in titles))
            self.assertFalse(any("secret" in t for t in titles))

            traversal = filesystem_mcp.mcp_find_media(
                path=str(root.parent),
                query="",
                base_root=str(root),
            )
            self.assertEqual(traversal, [])

    def test_normalizes_all_three_tiers_into_unified_schema(self) -> None:
        raw_items = [
            {
                "type": "image",
                "url": "/api/mcp/media?path=assets%2Fshot.png",
                "title": "Workspace Screenshot",
                "source": "mcp",
                "mimeType": "image/png",
            },
            {
                "type": "image",
                "url": "/api/media/generated/abc-123",
                "title": "System Topology",
                "source": "generated",
                "mimeType": "image/png",
            },
            {
                "type": "video",
                "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "title": "Architecture Walkthrough",
                "source": "web",
            },
            {
                "type": "audio",  # unsupported type should be dropped
                "url": "https://example.com/song.mp3",
                "title": "Dropped",
                "source": "web",
            },
        ]

        normalized = hybrid_wrapper.normalize_media_list(raw_items)
        self.assertEqual(len(normalized), 3)
        self.assertEqual(normalized[0]["source"], "mcp")
        self.assertEqual(normalized[1]["source"], "generated")
        self.assertEqual(normalized[2]["source"], "web")
        self.assertEqual(normalized[2]["url"], "https://www.youtube.com/embed/dQw4w9WgXcQ")

    def test_hybrid_wrapper_with_media_executes_tool_calls_and_supports_text_only(self) -> None:
        png_bytes = b"\x89PNG\r\n\x1a\nfake"
        b64_png = base64.b64encode(png_bytes).decode("ascii")

        mock_client = MagicMock()
        # First call returns a generate_image function call
        tool_call_resp = SimpleNamespace(
            text="Here is a generated system diagram.",
            function_calls=[
                SimpleNamespace(
                    name="generate_image",
                    args={"prompt": "Event-driven RAG diagram", "title": "RAG Diagram"},
                )
            ],
        )
        # Second call inside generate_image_tool returns inline image data
        image_gen_resp = SimpleNamespace(
            candidates=[
                SimpleNamespace(
                    content=SimpleNamespace(
                        parts=[
                            SimpleNamespace(
                                inline_data=SimpleNamespace(data=b64_png, mime_type="image/png")
                            )
                        ]
                    )
                )
            ]
        )
        mock_client.models.generate_content.side_effect = [tool_call_resp, image_gen_resp]

        result = hybrid_wrapper.hybrid_llm_wrapper_with_media(
            user_input="Diagram an event-driven RAG architecture",
            client=mock_client,
        )
        self.assertEqual(result["text"], "Here is a generated system diagram.")
        self.assertEqual(len(result["media"]), 1)
        self.assertEqual(result["media"][0]["source"], "generated")
        self.assertEqual(result["media"][0]["type"], "image")
        self.assertTrue(result["media"][0]["url"].startswith("data:image/png;base64,"))

        # Text-only backward compatibility (media: [])
        text_only_client = MagicMock()
        text_only_client.models.generate_content.return_value = SimpleNamespace(
            text="Pure TypeScript explanation.",
            function_calls=[],
        )
        text_result = hybrid_wrapper.hybrid_llm_wrapper_with_media(
            user_input="Explain async/await",
            client=text_only_client,
        )
        self.assertEqual(text_result["text"], "Pure TypeScript explanation.")
        self.assertEqual(text_result["media"], [])


if __name__ == "__main__":
    unittest.main()
