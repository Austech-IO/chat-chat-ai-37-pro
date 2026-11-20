"""
Austech AI — Hybrid Gemini + MCP & Remote OpenAI-Compatible Python Wrapper
Connects the modern Google GenAI SDK (`google-genai`) and remote OpenAI-compatible
providers (`opencode/big-pickle`) with `filesystem_mcp` working sparks and a
3-tier normalized rich media routing pipeline (mcp -> generated -> web).
"""

from __future__ import annotations

import base64
import json
import logging
import os
import re
import time
import urllib.error
import urllib.request
import uuid
from typing import Any, Iterator, Optional
from urllib.parse import parse_qs, quote, urlparse

try:
    import httpx
except ImportError:  # pragma: no cover - fallback to stdlib urllib when httpx isn't installed
    httpx = None  # type: ignore[assignment]

try:
    from google import genai
    from google.genai import types
except ImportError:  # pragma: no cover - test environments without google-genai wheel
    genai = None  # type: ignore[assignment]
    types = None  # type: ignore[assignment]

from filesystem_mcp import (
    mcp_find_media,
    read_file_content,
    read_folder_structure,
    search_workspace_sparks,
)
from provider_config import (
    build_ollama_model_metadata,
    get_big_pickle_config,
    get_local_ollama_default_registry,
    get_ollama_config,
    is_big_pickle_model,
    is_ollama_embedding_model,
    is_ollama_model,
    resolve_big_pickle_wire_model,
    resolve_ollama_wire_model,
    strip_ollama_prefix,
)

logger = logging.getLogger(__name__)

DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen"
IMAGE_GENERATION_MODEL = "gemini-3.1-flash-lite-image"

VALID_MEDIA_TYPES = {"image", "video"}
VALID_MEDIA_SOURCES = {"mcp", "generated", "web"}

_YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,20}$")


class ProviderError(RuntimeError):
    """Structured error raised by remote LLM provider integrations."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "PROVIDER_ERROR",
        status: int = 500,
        provider: str = "opencode",
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.provider = provider


class ProviderConfigurationError(ProviderError):
    def __init__(self, message: str, provider: str = "opencode") -> None:
        super().__init__(
            message,
            code="PROVIDER_NOT_CONFIGURED",
            status=503,
            provider=provider,
        )


class ProviderRateLimitError(ProviderError):
    def __init__(self, message: str, provider: str = "opencode") -> None:
        super().__init__(
            message,
            code="PROVIDER_RATE_LIMIT",
            status=429,
            provider=provider,
        )


class ProviderUpstreamError(ProviderError):
    def __init__(
        self,
        message: str,
        *,
        status: int = 502,
        provider: str = "opencode",
    ) -> None:
        super().__init__(
            message,
            code="PROVIDER_UPSTREAM_ERROR",
            status=status,
            provider=provider,
        )


class ProviderValidationError(ProviderError):
    def __init__(
        self,
        message: str,
        *,
        code: str = "PROVIDER_VALIDATION_ERROR",
        provider: str = "ollama",
    ) -> None:
        super().__init__(
            message,
            code=code,
            status=400,
            provider=provider,
        )


def to_embeddable_video_url(url: str) -> str:
    """Converts watch/short YouTube links into embeddable https://www.youtube.com/embed/<id> URLs."""
    parsed = urlparse(url)
    host = parsed.netloc.lower().removeprefix("www.")
    if host == "youtu.be":
        vid = parsed.path.strip("/").split("/")[0]
        if _YOUTUBE_ID_RE.match(vid):
            return f"https://www.youtube.com/embed/{quote(vid)}"
    if host in {"youtube.com", "m.youtube.com", "youtube-nocookie.com"}:
        if parsed.path.startswith("/embed/"):
            return url
        if parsed.path.startswith("/shorts/"):
            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) >= 2 and _YOUTUBE_ID_RE.match(parts[1]):
                return f"https://www.youtube.com/embed/{quote(parts[1])}"
        qs = parse_qs(parsed.query)
        vid_list = qs.get("v")
        if vid_list and _YOUTUBE_ID_RE.match(vid_list[0]):
            return f"https://www.youtube.com/embed/{quote(vid_list[0])}"
    return url


def normalize_media_item(
    raw: dict[str, Any],
    default_source: str = "web",
) -> Optional[dict[str, str]]:
    """Validates and normalizes any tool output item into the Unified Media Schema."""
    if not isinstance(raw, dict):
        return None

    media_type = str(raw.get("type", "")).strip().lower()
    if media_type not in VALID_MEDIA_TYPES:
        return None

    url = str(raw.get("url", "")).strip()
    if not url:
        return None

    source = str(raw.get("source", default_source)).strip().lower()
    if source not in VALID_MEDIA_SOURCES:
        source = default_source if default_source in VALID_MEDIA_SOURCES else "web"

    if media_type == "video" and source == "web":
        url = to_embeddable_video_url(url)

    title = str(raw.get("title", "")).strip() or "Media Attachment"
    normalized: dict[str, str] = {
        "type": media_type,
        "url": url,
        "title": title,
        "source": source,
    }

    thumb = raw.get("thumbnailUrl") or raw.get("thumbnail_url")
    if isinstance(thumb, str) and thumb.strip():
        normalized["thumbnailUrl"] = thumb.strip()

    mime = raw.get("mimeType") or raw.get("mime_type")
    if isinstance(mime, str) and mime.strip():
        normalized["mimeType"] = mime.strip()

    return normalized


def normalize_media_list(
    items: list[dict[str, Any]],
    default_source: str = "web",
) -> list[dict[str, str]]:
    """Normalizes and deduplicates a list of candidate media items."""
    seen_urls: set[str] = set()
    normalized: list[dict[str, str]] = []
    for item in items:
        clean = normalize_media_item(item, default_source=default_source)
        if not clean:
            continue
        if clean["url"] in seen_urls:
            continue
        seen_urls.add(clean["url"])
        normalized.append(clean)
    return normalized


def _create_client() -> Any:
    if genai is None:
        raise RuntimeError("google-genai package is not installed.")
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError(
            "GEMINI_API_KEY environment variable is not configured on the server."
        )
    return genai.Client(api_key=api_key)


def generate_image_tool(
    prompt: str,
    title: Optional[str] = None,
    aspect_ratio: str = "1:1",
    client: Any = None,
) -> list[dict[str, str]]:
    """Tier 2 Media Tool: Generates a new image via Gemini image model and normalizes output."""
    active_client = client or _create_client()
    config_kwargs: dict[str, Any] = {}
    if types is not None and hasattr(types, "GenerateContentConfig") and hasattr(types, "ImageConfig"):
        config_kwargs["config"] = types.GenerateContentConfig(
            image_config=types.ImageConfig(aspect_ratio=aspect_ratio)
        )

    response = active_client.models.generate_content(
        model=IMAGE_GENERATION_MODEL,
        contents=prompt,
        **config_kwargs,
    )

    items: list[dict[str, str]] = []
    candidates = getattr(response, "candidates", None) or []
    parts = getattr(getattr(candidates[0], "content", None), "parts", None) if candidates else None
    for part in parts or []:
        inline = getattr(part, "inline_data", None)
        data = getattr(inline, "data", None) if inline else None
        if data:
            mime = getattr(inline, "mime_type", None) or "image/png"
            if isinstance(data, (bytes, bytearray)):
                b64 = base64.b64encode(data).decode("ascii")
            else:
                b64 = str(data)
            items.append(
                {
                    "type": "image",
                    "url": f"data:{mime};base64,{b64}",
                    "title": title or prompt[:72],
                    "source": "generated",
                    "mimeType": mime,
                }
            )
    return normalize_media_list(items, default_source="generated")


def search_media_tool(
    query: str,
    media_type: str = "all",
    client: Any = None,
) -> list[dict[str, str]]:
    """Tier 3 Media Tool: Searches real-world images or videos via Gemini Google Search grounding."""
    active_client = client or _create_client()
    config_kwargs: dict[str, Any] = {}
    if types is not None and hasattr(types, "GenerateContentConfig"):
        config_kwargs["config"] = types.GenerateContentConfig(
            tools=[types.Tool(google_search=types.GoogleSearch())],
        )

    search_prompt = (
        f"Find real-world direct {media_type} media URLs or YouTube links for: {query}. "
        "Include authoritative web references."
    )
    response = active_client.models.generate_content(
        model=DEFAULT_GEMINI_MODEL,
        contents=search_prompt,
        **config_kwargs,
    )

    found: list[dict[str, Any]] = []
    candidates = getattr(response, "candidates", None) or []
    grounding = getattr(candidates[0], "grounding_metadata", None) if candidates else None
    chunks = getattr(grounding, "grounding_chunks", None) or []
    for chunk in chunks:
        web = getattr(chunk, "web", None)
        uri = getattr(web, "uri", None) if web else None
        chunk_title = getattr(web, "title", None) if web else None
        if not isinstance(uri, str) or not uri.startswith(("https://", "http://")):
            continue
        lower = uri.lower()
        if any(ext in lower for ext in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg")):
            if media_type in ("all", "image"):
                found.append({"type": "image", "url": uri, "title": chunk_title or query, "source": "web"})
        elif "youtube.com" in lower or "youtu.be" in lower or any(ext in lower for ext in (".mp4", ".webm", ".mov")):
            if media_type in ("all", "video"):
                found.append({"type": "video", "url": uri, "title": chunk_title or query, "source": "web"})

    return normalize_media_list(found, default_source="web")


def get_media_tool_registry() -> dict[str, dict[str, Any]]:
    """Normalized 3-tier tool registry schema for Gemini & OpenAI-compatible Function Calling."""
    return {
        "mcp_find_media": {
            "tier": 1,
            "description": (
                "Tier 1 (Highest Priority): Search local MCP workspace directories for existing "
                "screenshots, diagrams, images (.png,.jpg,.webp,.gif,.svg) or videos (.mp4,.webm,.mov)."
            ),
            "handler": mcp_find_media,
        },
        "generate_image": {
            "tier": 2,
            "description": (
                "Tier 2: Generate a new image/diagram/illustration via Gemini image backend "
                "when the user asks to create, design, diagram, or visualize something new."
            ),
            "handler": generate_image_tool,
        },
        "search_media": {
            "tier": 3,
            "description": (
                "Tier 3: Search the web for real-world photos, references, or embeddable video tutorials/clips."
            ),
            "handler": search_media_tool,
        },
    }


def _get_openai_tool_schemas() -> list[dict[str, Any]]:
    registry = get_media_tool_registry()
    return [
        {
            "type": "function",
            "function": {
                "name": "mcp_find_media",
                "description": registry["mcp_find_media"]["description"],
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {"type": "string"},
                        "media_type": {"type": "string", "enum": ["all", "image", "video"]},
                    },
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "generate_image",
                "description": registry["generate_image"]["description"],
                "parameters": {
                    "type": "object",
                    "properties": {
                        "prompt": {"type": "string"},
                        "title": {"type": "string"},
                        "aspect_ratio": {"type": "string"},
                    },
                    "required": ["prompt"],
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "search_media",
                "description": registry["search_media"]["description"],
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {"type": "string"},
                        "media_type": {"type": "string", "enum": ["all", "image", "video"]},
                    },
                    "required": ["query"],
                },
            },
        },
    ]


def build_tiered_media_system_instruction(combined_context: str = "") -> str:
    """Constructs the strict tiered media routing + MCP sparks system instruction."""
    base = (
        "You are an expert full-stack AI engineer working inside Austech AI.\n"
        "Use the MCP LocalFileServer working sparks below to answer accurately, "
        "citing exact file paths and keeping markdown tables compact (2-3 columns).\n\n"
        "Tiered Media Tool Routing Priority:\n"
        "1. Tier 1 — mcp_find_media: Check local/MCP workspace images and videos first whenever local assets may apply.\n"
        "2. Tier 2 — generate_image: Generate a custom image or diagram when the user asks to create, design, diagram, or visualize something new.\n"
        "3. Tier 3 — search_media: Search web photos or video clips/tutorials only when local files do not exist and new generation is not requested.\n"
    )
    if combined_context:
        return f"{base}\n{combined_context}"
    return base


def dispatch_media_tool_call(
    tool_name: str,
    args: dict[str, Any],
    workspace_path: str = ".",
    client: Any = None,
) -> list[dict[str, str]]:
    """Executes one of the three registered media tools and returns normalized schema items."""
    if tool_name == "mcp_find_media":
        raw = mcp_find_media(
            path=str(args.get("path") or workspace_path or "."),
            query=str(args.get("query") or ""),
            media_type=str(args.get("media_type") or "all"),
            base_root=workspace_path or None,
        )
        return normalize_media_list(raw, default_source="mcp")

    if tool_name == "generate_image":
        return generate_image_tool(
            prompt=str(args.get("prompt") or ""),
            title=args.get("title"),
            aspect_ratio=str(args.get("aspect_ratio") or "1:1"),
            client=client,
        )

    if tool_name == "search_media":
        return search_media_tool(
            query=str(args.get("query") or ""),
            media_type=str(args.get("media_type") or "all"),
            client=client,
        )

    return []


def _assemble_mcp_context(
    user_input: str,
    workspace_path: Optional[str] = None,
    file_context: Optional[str] = None,
    target_files: Optional[list[str]] = None,
) -> str:
    context_sections: list[str] = []

    if workspace_path:
        structure = read_folder_structure(workspace_path)
        context_sections.append(f"Workspace Folder Structure:\n{structure}")

        sparks = search_workspace_sparks(workspace_path, user_input, top_k=5)
        if sparks and not sparks.startswith("No matching"):
            context_sections.append(f"Top Relevant MCP Working Sparks:\n{sparks}")

    if target_files:
        for file_path in target_files:
            content = read_file_content(file_path, base_root=workspace_path)
            context_sections.append(f"[File: {file_path}]\n{content}")

    if file_context:
        context_sections.append(f"Additional Uploaded File Context:\n{file_context}")

    return "\n\n====================\n\n".join(context_sections)


_OLLAMA_TAGS_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}


def clear_ollama_models_cache() -> None:
    """Clears the short-lived `/api/tags` discovery cache."""
    _OLLAMA_TAGS_CACHE.clear()


def _perform_http_get(
    url: str,
    *,
    timeout_seconds: float,
    http_client: Any = None,
) -> tuple[int, str]:
    """Executes an HTTP GET returning (status_code, body_text)."""
    if http_client is not None:
        resp = http_client.get(url, timeout=timeout_seconds)
        status_code = int(getattr(resp, "status_code", 200))
        body_text = getattr(resp, "text", None)
        if body_text is None and hasattr(resp, "json"):
            body_text = json.dumps(resp.json())
        return status_code, str(body_text or "")

    if httpx is not None:
        with httpx.Client(timeout=timeout_seconds) as client:
            resp = client.get(url)
            return resp.status_code, resp.text

    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout_seconds) as resp:
            return int(resp.status), resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as err:
        return int(err.code), err.read().decode("utf-8", errors="replace")


def _perform_http_post(
    url: str,
    *,
    headers: dict[str, str],
    payload: dict[str, Any],
    timeout_seconds: float,
    http_client: Any = None,
) -> tuple[int, str, list[str]]:
    """
    Executes an HTTP POST returning (status_code, body_text, sse_lines).
    Uses injected `http_client` when supplied, `httpx` when installed, or stdlib `urllib`.
    """
    if http_client is not None:
        resp = http_client.post(url, headers=headers, json=payload, timeout=timeout_seconds)
        status_code = int(getattr(resp, "status_code", 200))
        if hasattr(resp, "iter_lines") and payload.get("stream"):
            lines = [
                line.decode("utf-8") if isinstance(line, bytes) else str(line)
                for line in resp.iter_lines()
            ]
            body_text = "\n".join(lines)
            return status_code, body_text, lines
        body_text = getattr(resp, "text", None)
        if body_text is None and hasattr(resp, "json"):
            body_text = json.dumps(resp.json())
        lines = str(body_text or "").splitlines()
        return status_code, str(body_text or ""), lines

    if httpx is not None:
        with httpx.Client(timeout=timeout_seconds) as client:
            resp = client.post(url, headers=headers, json=payload)
            lines = resp.text.splitlines() if payload.get("stream") else []
            return resp.status_code, resp.text, lines

    encoded = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=encoded, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout_seconds) as resp:
            raw_bytes = resp.read()
            text = raw_bytes.decode("utf-8", errors="replace")
            lines = text.splitlines() if payload.get("stream") else []
            return int(resp.status), text, lines
    except urllib.error.HTTPError as err:
        raw_err = err.read().decode("utf-8", errors="replace")
        return int(err.code), raw_err, []


def _iter_http_post_lines(
    url: str,
    *,
    headers: dict[str, str],
    payload: dict[str, Any],
    timeout_seconds: float,
    http_client: Any = None,
) -> Iterator[str]:
    """
    Yields streamed response lines incrementally when possible for `/api/chat` NDJSON streaming.
    """
    if http_client is not None:
        resp = http_client.post(url, headers=headers, json=payload, timeout=timeout_seconds)
        status_code = int(getattr(resp, "status_code", 200))
        if status_code >= 400:
            body_text = getattr(resp, "text", "") or ""
            raise ProviderUpstreamError(
                _extract_error_message(body_text, f"Ollama returned HTTP {status_code}."),
                status=status_code,
                provider="ollama",
            )
        if hasattr(resp, "iter_lines"):
            for raw_line in resp.iter_lines():
                yield raw_line.decode("utf-8") if isinstance(raw_line, bytes) else str(raw_line)
            return
        body_text = getattr(resp, "text", None)
        if body_text is None and hasattr(resp, "json"):
            body_text = json.dumps(resp.json())
        for line in str(body_text or "").splitlines():
            yield line
        return

    if httpx is not None:
        with httpx.Client(timeout=timeout_seconds) as client:
            with client.stream("POST", url, headers=headers, json=payload) as resp:
                if resp.status_code >= 400:
                    raw_err = resp.read().decode("utf-8", errors="replace")
                    raise ProviderUpstreamError(
                        _extract_error_message(raw_err, f"Ollama returned HTTP {resp.status_code}."),
                        status=resp.status_code,
                        provider="ollama",
                    )
                for line in resp.iter_lines():
                    yield line
        return

    encoded = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=encoded, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout_seconds) as resp:
            for raw_line in resp:
                yield raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
    except urllib.error.HTTPError as err:
        raw_err = err.read().decode("utf-8", errors="replace")
        raise ProviderUpstreamError(
            _extract_error_message(raw_err, f"Ollama returned HTTP {err.code}."),
            status=int(err.code),
            provider="ollama",
        ) from err


def _parse_openai_tool_arguments(raw_args: Any) -> dict[str, Any]:
    if isinstance(raw_args, dict):
        return raw_args
    if isinstance(raw_args, str) and raw_args.strip():
        try:
            parsed = json.loads(raw_args)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            return {}
    return {}


def _extract_error_message(body_text: str, default_msg: str) -> str:
    try:
        parsed = json.loads(body_text)
        err = parsed.get("error")
        if isinstance(err, dict) and err.get("message"):
            return str(err["message"])
        if isinstance(err, str) and err:
            return err
        if parsed.get("message"):
            return str(parsed["message"])
    except Exception:
        pass
    return body_text.strip() or default_msg


def call_big_pickle_chat_completions(
    user_input: str,
    *,
    system_instruction: str,
    model_name: str = "opencode/big-pickle",
    workspace_path: Optional[str] = None,
    stream: bool = False,
    timeout_seconds: float = 45.0,
    max_retries: int = 2,
    retry_backoff_seconds: float = 0.25,
    env: Optional[dict[str, str]] = None,
    http_client: Any = None,
    media_client: Any = None,
) -> dict[str, Any]:
    """
    Executes a remote OpenAI-compatible `/chat/completions` request against
    opencode/big-pickle (`BIG_PICKLE_BASE_URL`, `BIG_PICKLE_API_KEY`, `BIG_PICKLE_MODEL`)
    and normalizes both `content` and `reasoning_content` + tool-dispatched `media`.
    """
    cfg = get_big_pickle_config(env)
    if not cfg["api_key"]:
        raise ProviderConfigurationError(
            "BIG_PICKLE_API_KEY is not configured. Set BIG_PICKLE_API_KEY in your environment to call opencode/big-pickle.",
            provider="opencode",
        )

    endpoint = f"{cfg['base_url']}/chat/completions"
    wire_model = resolve_big_pickle_wire_model(model_name, env)
    headers = {
        "Authorization": f"Bearer {cfg['api_key']}",
        "Content-Type": "application/json",
    }
    payload: dict[str, Any] = {
        "model": wire_model,
        "messages": [
            {"role": "system", "content": system_instruction},
            {"role": "user", "content": user_input},
        ],
        "tools": _get_openai_tool_schemas(),
        "stream": stream,
    }

    last_error: Optional[Exception] = None
    status_code = 500
    body_text = ""
    sse_lines: list[str] = []

    for attempt in range(max_retries + 1):
        try:
            status_code, body_text, sse_lines = _perform_http_post(
                endpoint,
                headers=headers,
                payload=payload,
                timeout_seconds=timeout_seconds,
                http_client=http_client,
            )
            if status_code == 429:
                msg = _extract_error_message(
                    body_text,
                    "opencode/big-pickle rate limit exceeded (HTTP 429).",
                )
                last_error = ProviderRateLimitError(msg, provider="opencode")
            elif status_code in (500, 502, 503, 504):
                msg = _extract_error_message(
                    body_text,
                    f"opencode/big-pickle returned upstream HTTP {status_code}.",
                )
                last_error = ProviderUpstreamError(msg, status=status_code, provider="opencode")
            elif status_code >= 400:
                msg = _extract_error_message(
                    body_text,
                    f"opencode/big-pickle request failed with HTTP {status_code}.",
                )
                raise ProviderUpstreamError(msg, status=status_code, provider="opencode")
            else:
                last_error = None
                break
        except ProviderError as err:
            if err.status not in (429, 500, 502, 503, 504):
                raise
            last_error = err
        except (TimeoutError, OSError, urllib.error.URLError) as exc:
            last_error = ProviderUpstreamError(
                f"Network or timeout error calling opencode/big-pickle: {exc}",
                status=504,
                provider="opencode",
            )

        if attempt < max_retries and retry_backoff_seconds > 0:
            time.sleep(retry_backoff_seconds * (2**attempt))

    if last_error is not None:
        raise last_error

    content_parts: list[str] = []
    reasoning_parts: list[str] = []
    tool_calls_raw: list[dict[str, Any]] = []
    response_id = str(uuid.uuid4())

    if stream:
        for raw_line in sse_lines:
            line = raw_line.strip()
            if not line.startswith("data:"):
                continue
            data_str = line[5:].strip()
            if not data_str or data_str == "[DONE]":
                continue
            try:
                chunk = json.loads(data_str)
            except json.JSONDecodeError:
                continue
            if chunk.get("id"):
                response_id = str(chunk["id"])
            choices = chunk.get("choices") or []
            if not choices:
                continue
            delta = choices[0].get("delta") or {}
            if delta.get("reasoning_content"):
                reasoning_parts.append(str(delta["reasoning_content"]))
            elif delta.get("reasoning"):
                reasoning_parts.append(str(delta["reasoning"]))
            if delta.get("content"):
                content_parts.append(str(delta["content"]))
            for tc in delta.get("tool_calls") or []:
                idx = int(tc.get("index", len(tool_calls_raw)))
                while len(tool_calls_raw) <= idx:
                    tool_calls_raw.append({"function": {"name": "", "arguments": ""}})
                fn = tc.get("function") or {}
                if fn.get("name"):
                    tool_calls_raw[idx]["function"]["name"] = str(fn["name"])
                if fn.get("arguments"):
                    tool_calls_raw[idx]["function"]["arguments"] += str(fn["arguments"])
    else:
        try:
            data = json.loads(body_text)
        except json.JSONDecodeError as exc:
            raise ProviderUpstreamError(
                f"Invalid JSON returned by opencode/big-pickle: {exc}",
                status=502,
                provider="opencode",
            ) from exc

        if data.get("id"):
            response_id = str(data["id"])
        choices = data.get("choices") or []
        message = (choices[0].get("message") or {}) if choices else {}
        if message.get("content"):
            content_parts.append(str(message["content"]))
        if message.get("reasoning_content"):
            reasoning_parts.append(str(message["reasoning_content"]))
        elif message.get("reasoning"):
            reasoning_parts.append(str(message["reasoning"]))
        for tc in message.get("tool_calls") or []:
            if isinstance(tc, dict):
                tool_calls_raw.append(tc)

    media_items: list[dict[str, str]] = []
    for tc in tool_calls_raw:
        fn = tc.get("function") or {}
        fn_name = str(fn.get("name") or "").strip()
        if not fn_name:
            continue
        fn_args = _parse_openai_tool_arguments(fn.get("arguments"))
        media_items.extend(
            dispatch_media_tool_call(
                fn_name,
                fn_args,
                workspace_path=workspace_path or ".",
                client=media_client,
            )
        )

    normalized_media = normalize_media_list(media_items)
    text_output = "".join(content_parts).strip()
    reasoning_output = "".join(reasoning_parts).strip() or None

    if normalized_media and not text_output:
        titles = ", ".join(m["title"] for m in normalized_media)
        text_output = f"Attached media resources: {titles}."

    return {
        "id": response_id,
        "text": text_output,
        "reasoning_content": reasoning_output,
        "media": normalized_media,
        "provider": "opencode",
        "model": wire_model,
        "is_local": False,
        "supports_reasoning": True,
        "context_window": cfg["context_window"],
        "fallback_used": False,
    }


def list_ollama_models(
    *,
    force_refresh: bool = False,
    cache_ttl_seconds: float = 15.0,
    timeout_seconds: float = 3.0,
    env: Optional[dict[str, str]] = None,
    http_client: Any = None,
) -> dict[str, Any]:
    """
    Discovers local Ollama models via `{OLLAMA_BASE_URL}/api/tags` with short-lived caching.
    Separates chat/code models from embedding-only models (`nomic-embed-text:latest`) and
    gracefully falls back to configured defaults if the Ollama daemon is unreachable.
    """
    cfg = get_ollama_config(env)
    base_url = cfg["base_url"]
    cache_key = base_url
    now = time.monotonic()

    if not force_refresh and http_client is None:
        cached = _OLLAMA_TAGS_CACHE.get(cache_key)
        if cached and (now - cached[0]) < cache_ttl_seconds:
            return dict(cached[1])

    endpoint = f"{base_url}/api/tags"
    try:
        status_code, body_text = _perform_http_get(
            endpoint,
            timeout_seconds=timeout_seconds,
            http_client=http_client,
        )
        if status_code >= 400:
            raise ProviderUpstreamError(
                _extract_error_message(body_text, f"Ollama /api/tags returned HTTP {status_code}."),
                status=status_code,
                provider="ollama",
            )
        parsed = json.loads(body_text or "{}")
        raw_models = parsed.get("models") or []
        discovered_entries: list[dict[str, Any]] = []
        seen_names: set[str] = set()
        for entry in raw_models:
            if not isinstance(entry, dict):
                continue
            name = str(entry.get("name") or entry.get("model") or "").strip()
            if not name or name in seen_names:
                continue
            seen_names.add(name)
            discovered_entries.append(
                build_ollama_model_metadata(
                    name,
                    env=env,
                    discovered=True,
                    size=entry.get("size"),
                    modified_at=entry.get("modified_at"),
                    details=entry.get("details") if isinstance(entry.get("details"), dict) else None,
                )
            )

        chat_models = [m for m in discovered_entries if not m["is_embedding_only"]]
        embedding_models = [m for m in discovered_entries if m["is_embedding_only"]]

        result = {
            "online": True,
            "provider": "ollama",
            "base_url": base_url,
            "default_model": cfg["default_model"],
            "embed_model": cfg["embed_model"],
            "timeout_seconds": cfg["timeout_seconds"],
            "models": chat_models,
            "embedding_models": embedding_models,
            "all_models": discovered_entries,
            "fallback_to_defaults": False,
            "error": None,
        }
        if http_client is None:
            _OLLAMA_TAGS_CACHE[cache_key] = (now, result)
        return result
    except Exception as exc:
        defaults = get_local_ollama_default_registry(env)
        chat_defaults = [m for m in defaults if not m["is_embedding_only"]]
        embed_defaults = [m for m in defaults if m["is_embedding_only"]]
        result = {
            "online": False,
            "provider": "ollama",
            "base_url": base_url,
            "default_model": cfg["default_model"],
            "embed_model": cfg["embed_model"],
            "timeout_seconds": cfg["timeout_seconds"],
            "models": chat_defaults,
            "embedding_models": embed_defaults,
            "all_models": defaults,
            "fallback_to_defaults": True,
            "error": (
                f"Ollama daemon unreachable at {base_url}. "
                f"Start it with `ollama serve` or configure OLLAMA_BASE_URL. ({exc})"
            ),
        }
        return result


def _get_cached_discovered_ollama_names(
    env: Optional[dict[str, str]] = None,
) -> list[str]:
    cfg = get_ollama_config(env)
    cached = _OLLAMA_TAGS_CACHE.get(cfg["base_url"])
    if not cached:
        return []
    return [str(m.get("model")) for m in (cached[1].get("all_models") or []) if m.get("model")]


def generate_ollama_embedding(
    text: str | list[str],
    *,
    model_name: Optional[str] = None,
    timeout_seconds: Optional[float] = None,
    env: Optional[dict[str, str]] = None,
    http_client: Any = None,
) -> dict[str, Any]:
    """
    Generates vector embeddings via local Ollama (`/api/embed`, falling back to `/api/embeddings`).
    Uses `OLLAMA_EMBED_MODEL` (default `nomic-embed-text:latest`).
    """
    cfg = get_ollama_config(env)
    wire_model = (
        strip_ollama_prefix(model_name)
        if model_name and strip_ollama_prefix(model_name)
        else str(cfg["embed_model"])
    )
    timeout = float(timeout_seconds if timeout_seconds is not None else cfg["timeout_seconds"])
    headers = {"Content-Type": "application/json"}
    embed_url = f"{cfg['base_url']}/api/embed"

    try:
        status_code, body_text, _ = _perform_http_post(
            embed_url,
            headers=headers,
            payload={"model": wire_model, "input": text},
            timeout_seconds=timeout,
            http_client=http_client,
        )
        if status_code == 404:
            # Compatibility fallback for older Ollama releases exposing `/api/embeddings`
            single_prompt = "\n".join(text) if isinstance(text, list) else text
            legacy_url = f"{cfg['base_url']}/api/embeddings"
            status_code, body_text, _ = _perform_http_post(
                legacy_url,
                headers=headers,
                payload={"model": wire_model, "prompt": single_prompt},
                timeout_seconds=timeout,
                http_client=http_client,
            )
            if status_code >= 400:
                raise ProviderUpstreamError(
                    _extract_error_message(body_text, f"Ollama embeddings failed ({status_code})."),
                    status=status_code,
                    provider="ollama",
                )
            parsed = json.loads(body_text or "{}")
            vec = parsed.get("embedding") or []
            return {
                "provider": "ollama",
                "model": wire_model,
                "is_local": True,
                "embeddings": [vec] if vec else [],
            }

        if status_code >= 400:
            raise ProviderUpstreamError(
                _extract_error_message(body_text, f"Ollama /api/embed failed ({status_code})."),
                status=status_code,
                provider="ollama",
            )
        parsed = json.loads(body_text or "{}")
        embeddings = parsed.get("embeddings")
        if embeddings is None and parsed.get("embedding") is not None:
            embeddings = [parsed["embedding"]]
        return {
            "provider": "ollama",
            "model": wire_model,
            "is_local": True,
            "embeddings": embeddings or [],
        }
    except ProviderError:
        raise
    except (TimeoutError, OSError, urllib.error.URLError) as exc:
        raise ProviderUpstreamError(
            f"Ollama daemon unreachable at {cfg['base_url']} while generating embeddings. Run `ollama serve`. ({exc})",
            status=503,
            provider="ollama",
        ) from exc


def _validate_ollama_chat_model(
    model_name: str,
    *,
    env: Optional[dict[str, str]] = None,
) -> str:
    wire_model = resolve_ollama_wire_model(model_name, env=env)
    if is_ollama_embedding_model(wire_model, env=env):
        raise ProviderValidationError(
            (
                f"Model '{wire_model}' is an embedding-only model and cannot be used for chat completions. "
                "Select a local chat/code model (e.g. qwen3.5:4b, gemma3:4b, qwen2.5-coder:7b) or use generate_ollama_embedding()."
            ),
            code="OLLAMA_EMBEDDING_MODEL_UNSUPPORTED",
            provider="ollama",
        )
    return wire_model


def stream_ollama_chat(
    user_input: str,
    *,
    system_instruction: str,
    model_name: str = "ollama/qwen3.5:4b",
    workspace_path: Optional[str] = None,
    timeout_seconds: Optional[float] = None,
    env: Optional[dict[str, str]] = None,
    http_client: Any = None,
    media_client: Any = None,
) -> Iterator[dict[str, Any]]:
    """
    Streams local Ollama `/api/chat` NDJSON lines cleanly into normalized
    `reasoning`, `text`, `media`, and `done` events.
    """
    cfg = get_ollama_config(env)
    wire_model = _validate_ollama_chat_model(model_name, env=env)
    timeout = float(timeout_seconds if timeout_seconds is not None else cfg["timeout_seconds"])
    endpoint = f"{cfg['base_url']}/api/chat"
    headers = {"Content-Type": "application/json"}
    payload: dict[str, Any] = {
        "model": wire_model,
        "messages": [
            {"role": "system", "content": system_instruction},
            {"role": "user", "content": user_input},
        ],
        "tools": _get_openai_tool_schemas(),
        "stream": True,
    }

    content_parts: list[str] = []
    reasoning_parts: list[str] = []
    tool_calls_raw: list[dict[str, Any]] = []

    try:
        for raw_line in _iter_http_post_lines(
            endpoint,
            headers=headers,
            payload=payload,
            timeout_seconds=timeout,
            http_client=http_client,
        ):
            line = raw_line.strip()
            if not line:
                continue
            try:
                chunk = json.loads(line)
            except json.JSONDecodeError:
                continue

            if chunk.get("error"):
                raise ProviderUpstreamError(
                    str(chunk["error"]),
                    status=502,
                    provider="ollama",
                )

            msg = chunk.get("message") or {}
            thinking_delta = msg.get("thinking") or msg.get("reasoning_content")
            if thinking_delta:
                delta_str = str(thinking_delta)
                reasoning_parts.append(delta_str)
                yield {"type": "reasoning", "delta": delta_str}

            content_delta = msg.get("content")
            if content_delta:
                delta_str = str(content_delta)
                content_parts.append(delta_str)
                yield {"type": "text", "delta": delta_str}

            for tc in msg.get("tool_calls") or []:
                if isinstance(tc, dict):
                    tool_calls_raw.append(tc)
    except ProviderError:
        raise
    except (TimeoutError, OSError, urllib.error.URLError) as exc:
        raise ProviderUpstreamError(
            f"Ollama daemon unreachable at {cfg['base_url']}. Run `ollama serve` and ensure `{wire_model}` is pulled. ({exc})",
            status=503,
            provider="ollama",
        ) from exc

    media_items: list[dict[str, str]] = []
    for tc in tool_calls_raw:
        fn = tc.get("function") or {}
        fn_name = str(fn.get("name") or "").strip()
        if not fn_name:
            continue
        fn_args = _parse_openai_tool_arguments(fn.get("arguments"))
        media_items.extend(
            dispatch_media_tool_call(
                fn_name,
                fn_args,
                workspace_path=workspace_path or ".",
                client=media_client,
            )
        )

    normalized_media = normalize_media_list(media_items)
    text_output = "".join(content_parts).strip()
    if normalized_media and not text_output:
        titles = ", ".join(m["title"] for m in normalized_media)
        text_output = f"Attached media resources: {titles}."
        yield {"type": "text", "delta": text_output}

    if normalized_media:
        yield {"type": "media", "media": normalized_media}

    meta = build_ollama_model_metadata(wire_model, env=env)
    result = {
        "id": str(uuid.uuid4()),
        "text": text_output,
        "reasoning_content": "".join(reasoning_parts).strip() or None,
        "media": normalized_media,
        "provider": "ollama",
        "model": wire_model,
        "is_local": True,
        "is_ollama": True,
        "supports_reasoning": meta["supports_reasoning"],
        "context_window": meta["context_window"],
        "fallback_used": False,
    }
    yield {"type": "done", "result": result}


def call_ollama_chat(
    user_input: str,
    *,
    system_instruction: str,
    model_name: str = "ollama/qwen3.5:4b",
    workspace_path: Optional[str] = None,
    stream: bool = False,
    timeout_seconds: Optional[float] = None,
    env: Optional[dict[str, str]] = None,
    http_client: Any = None,
    media_client: Any = None,
) -> dict[str, Any]:
    """
    Executes a local Ollama `/api/chat` request (non-streaming or streamed-aggregated)
    and returns the wrapper's unified response dict.
    """
    if stream:
        final_result: Optional[dict[str, Any]] = None
        for event in stream_ollama_chat(
            user_input,
            system_instruction=system_instruction,
            model_name=model_name,
            workspace_path=workspace_path,
            timeout_seconds=timeout_seconds,
            env=env,
            http_client=http_client,
            media_client=media_client,
        ):
            if event.get("type") == "done":
                final_result = event.get("result")
        if final_result is not None:
            return final_result

    cfg = get_ollama_config(env)
    wire_model = _validate_ollama_chat_model(model_name, env=env)
    timeout = float(timeout_seconds if timeout_seconds is not None else cfg["timeout_seconds"])
    endpoint = f"{cfg['base_url']}/api/chat"
    headers = {"Content-Type": "application/json"}
    payload: dict[str, Any] = {
        "model": wire_model,
        "messages": [
            {"role": "system", "content": system_instruction},
            {"role": "user", "content": user_input},
        ],
        "tools": _get_openai_tool_schemas(),
        "stream": False,
    }

    try:
        status_code, body_text, _ = _perform_http_post(
            endpoint,
            headers=headers,
            payload=payload,
            timeout_seconds=timeout,
            http_client=http_client,
        )
    except (TimeoutError, OSError, urllib.error.URLError) as exc:
        raise ProviderUpstreamError(
            f"Ollama daemon unreachable at {cfg['base_url']}. Run `ollama serve` and ensure `{wire_model}` is pulled. ({exc})",
            status=503,
            provider="ollama",
        ) from exc

    if status_code >= 400:
        raise ProviderUpstreamError(
            _extract_error_message(body_text, f"Ollama /api/chat failed with HTTP {status_code}."),
            status=status_code,
            provider="ollama",
        )

    try:
        data = json.loads(body_text or "{}")
    except json.JSONDecodeError as exc:
        raise ProviderUpstreamError(
            f"Invalid JSON returned by Ollama /api/chat: {exc}",
            status=502,
            provider="ollama",
        ) from exc

    if data.get("error"):
        raise ProviderUpstreamError(str(data["error"]), status=502, provider="ollama")

    msg = data.get("message") or {}
    text_output = str(msg.get("content") or "").strip()
    reasoning_output = (
        str(msg.get("thinking") or msg.get("reasoning_content") or "").strip() or None
    )

    media_items: list[dict[str, str]] = []
    for tc in msg.get("tool_calls") or []:
        if not isinstance(tc, dict):
            continue
        fn = tc.get("function") or {}
        fn_name = str(fn.get("name") or "").strip()
        if not fn_name:
            continue
        fn_args = _parse_openai_tool_arguments(fn.get("arguments"))
        media_items.extend(
            dispatch_media_tool_call(
                fn_name,
                fn_args,
                workspace_path=workspace_path or ".",
                client=media_client,
            )
        )

    normalized_media = normalize_media_list(media_items)
    if normalized_media and not text_output:
        titles = ", ".join(m["title"] for m in normalized_media)
        text_output = f"Attached media resources: {titles}."

    meta = build_ollama_model_metadata(wire_model, env=env)
    return {
        "id": str(uuid.uuid4()),
        "text": text_output,
        "reasoning_content": reasoning_output,
        "media": normalized_media,
        "provider": "ollama",
        "model": wire_model,
        "is_local": True,
        "is_ollama": True,
        "supports_reasoning": meta["supports_reasoning"],
        "context_window": meta["context_window"],
        "fallback_used": False,
    }


def _run_gemini_with_media(
    user_input: str,
    *,
    system_instruction: str,
    workspace_path: Optional[str] = None,
    model_name: str = DEFAULT_GEMINI_MODEL,
    client: Any = None,
) -> dict[str, Any]:
    active_client = client or _create_client()

    config_obj: Any = None
    if types is not None and hasattr(types, "GenerateContentConfig"):
        tool_decls = [
            types.FunctionDeclaration(
                name="mcp_find_media",
                description=get_media_tool_registry()["mcp_find_media"]["description"],
                parameters=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "query": types.Schema(type=types.Type.STRING),
                        "media_type": types.Schema(type=types.Type.STRING),
                    },
                ),
            ),
            types.FunctionDeclaration(
                name="generate_image",
                description=get_media_tool_registry()["generate_image"]["description"],
                parameters=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "prompt": types.Schema(type=types.Type.STRING),
                        "title": types.Schema(type=types.Type.STRING),
                        "aspect_ratio": types.Schema(type=types.Type.STRING),
                    },
                    required=["prompt"],
                ),
            ),
            types.FunctionDeclaration(
                name="search_media",
                description=get_media_tool_registry()["search_media"]["description"],
                parameters=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "query": types.Schema(type=types.Type.STRING),
                        "media_type": types.Schema(type=types.Type.STRING),
                    },
                    required=["query"],
                ),
            ),
        ]
        config_obj = types.GenerateContentConfig(
            system_instruction=system_instruction,
            tools=[types.Tool(function_declarations=tool_decls)],
        )

    response = active_client.models.generate_content(
        model=model_name,
        contents=user_input,
        config=config_obj,
    )

    media_items: list[dict[str, str]] = []
    function_calls = getattr(response, "function_calls", None) or []
    for fc in function_calls:
        fc_name = getattr(fc, "name", "")
        fc_args = getattr(fc, "args", {}) or {}
        if not isinstance(fc_args, dict):
            fc_args = dict(fc_args)
        media_items.extend(
            dispatch_media_tool_call(
                fc_name,
                fc_args,
                workspace_path=workspace_path or ".",
                client=active_client,
            )
        )

    normalized_media = normalize_media_list(media_items)
    text_output = getattr(response, "text", None) or ""
    if function_calls and not text_output:
        follow_up = active_client.models.generate_content(
            model=model_name,
            contents=(
                f"User query: {user_input}\n\n"
                f"Attached media items ready for display ({len(normalized_media)}): "
                f"{[m['title'] for m in normalized_media]}.\n"
                "Provide a concise, helpful response referencing those attachments."
            ),
            config=(
                types.GenerateContentConfig(system_instruction=system_instruction)
                if types is not None and hasattr(types, "GenerateContentConfig")
                else None
            ),
        )
        text_output = getattr(follow_up, "text", None) or ""

    return {
        "id": str(uuid.uuid4()),
        "text": text_output,
        "reasoning_content": None,
        "media": normalized_media,
        "provider": "google",
        "model": model_name,
        "is_local": False,
        "supports_reasoning": True,
        "context_window": 1000000,
        "fallback_used": False,
    }


def _resolve_target_is_ollama(
    model_name: str,
    *,
    env: Optional[dict[str, str]] = None,
) -> bool:
    discovered = _get_cached_discovered_ollama_names(env)
    return is_ollama_model(model_name, env=env, discovered_models=discovered)


def _execute_fallback_model(
    user_input: str,
    *,
    failed_model: str,
    exc: Exception,
    system_instruction: str,
    workspace_path: Optional[str],
    fallback_model: Optional[str],
    client: Any,
    http_client: Any,
    env: Optional[dict[str, str]],
    stream: bool,
) -> tuple[Optional[dict[str, Any]], Optional[Iterator[dict[str, Any]]]]:
    """
    Executes safe fallback to either Gemini or a local Ollama chat model when enabled.
    Returns (sync_result, stream_iterator).
    """
    if not fallback_model:
        return None, None

    if _resolve_target_is_ollama(fallback_model, env=env) and not is_ollama_embedding_model(
        fallback_model, env=env
    ):
        logger.warning(
            "%s failed (%s); falling back safely to local Ollama (%s).",
            failed_model,
            exc,
            fallback_model,
        )
        if stream:
            def _wrapped_stream() -> Iterator[dict[str, Any]]:
                for ev in stream_ollama_chat(
                    user_input,
                    system_instruction=system_instruction,
                    model_name=fallback_model,
                    workspace_path=workspace_path,
                    env=env,
                    http_client=http_client,
                    media_client=client,
                ):
                    if ev.get("type") == "done" and isinstance(ev.get("result"), dict):
                        ev["result"]["fallback_used"] = True
                        ev["result"]["fallback_from"] = failed_model
                        ev["result"]["fallback_reason"] = str(exc)
                    yield ev

            return None, _wrapped_stream()

        res = call_ollama_chat(
            user_input,
            system_instruction=system_instruction,
            model_name=fallback_model,
            workspace_path=workspace_path,
            stream=False,
            env=env,
            http_client=http_client,
            media_client=client,
        )
        res["fallback_used"] = True
        res["fallback_from"] = failed_model
        res["fallback_reason"] = str(exc)
        return res, None

    source_env = env if env is not None else os.environ
    can_fallback_to_gemini = (
        not is_big_pickle_model(fallback_model, env=env)
        and (client is not None or bool((source_env.get("GEMINI_API_KEY") or "").strip()))
    )
    if not can_fallback_to_gemini:
        return None, None

    logger.warning(
        "%s failed (%s); falling back safely to %s.",
        failed_model,
        exc,
        fallback_model,
    )
    fallback_result = _run_gemini_with_media(
        user_input,
        system_instruction=system_instruction,
        workspace_path=workspace_path,
        model_name=fallback_model or DEFAULT_GEMINI_MODEL,
        client=client,
    )
    fallback_result["fallback_used"] = True
    fallback_result["fallback_from"] = failed_model
    fallback_result["fallback_reason"] = str(exc)
    return fallback_result, None


def hybrid_llm_wrapper_with_media(
    user_input: str,
    workspace_path: Optional[str] = None,
    file_context: Optional[str] = None,
    target_files: Optional[list[str]] = None,
    model_name: str = DEFAULT_GEMINI_MODEL,
    client: Any = None,
    *,
    http_client: Any = None,
    env: Optional[dict[str, str]] = None,
    fallback_model: Optional[str] = DEFAULT_GEMINI_MODEL,
    enable_fallback: bool = True,
    timeout_seconds: Optional[float] = None,
    max_retries: int = 2,
    retry_backoff_seconds: float = 0.25,
) -> dict[str, Any]:
    """
    Combines persistent MCP local file context ('working sparks') with:
    - Google Gemini (`gemini-4-hydrogen`)
    - Remote OpenAI-compatible `opencode/big-pickle`
    - Local Ollama models (`ollama/qwen3.5:4b`, `gemma3:4b`, `qwen2.5-coder:7b`, etc.)
    while preserving normalized rich media tool attachments (media: []).
    """
    combined_context = _assemble_mcp_context(
        user_input,
        workspace_path=workspace_path,
        file_context=file_context,
        target_files=target_files,
    )
    system_instruction = build_tiered_media_system_instruction(combined_context)

    if _resolve_target_is_ollama(model_name, env=env):
        # Never swallow embedding-only validation errors via fallback
        _validate_ollama_chat_model(model_name, env=env)
        try:
            return call_ollama_chat(
                user_input,
                system_instruction=system_instruction,
                model_name=model_name,
                workspace_path=workspace_path,
                stream=False,
                timeout_seconds=timeout_seconds,
                env=env,
                http_client=http_client,
                media_client=client,
            )
        except ProviderError as exc:
            if enable_fallback and fallback_model and not _resolve_target_is_ollama(fallback_model, env=env):
                fb_res, _ = _execute_fallback_model(
                    user_input,
                    failed_model=model_name,
                    exc=exc,
                    system_instruction=system_instruction,
                    workspace_path=workspace_path,
                    fallback_model=fallback_model,
                    client=client,
                    http_client=http_client,
                    env=env,
                    stream=False,
                )
                if fb_res is not None:
                    return fb_res
            raise

    if is_big_pickle_model(model_name, env=env):
        effective_timeout = float(timeout_seconds if timeout_seconds is not None else 45.0)
        try:
            return call_big_pickle_chat_completions(
                user_input,
                system_instruction=system_instruction,
                model_name=model_name,
                workspace_path=workspace_path,
                stream=False,
                timeout_seconds=effective_timeout,
                max_retries=max_retries,
                retry_backoff_seconds=retry_backoff_seconds,
                env=env,
                http_client=http_client,
                media_client=client,
            )
        except ProviderError as exc:
            if enable_fallback:
                fb_res, _ = _execute_fallback_model(
                    user_input,
                    failed_model=model_name,
                    exc=exc,
                    system_instruction=system_instruction,
                    workspace_path=workspace_path,
                    fallback_model=fallback_model,
                    client=client,
                    http_client=http_client,
                    env=env,
                    stream=False,
                )
                if fb_res is not None:
                    return fb_res
            raise

    try:
        return _run_gemini_with_media(
            user_input,
            system_instruction=system_instruction,
            workspace_path=workspace_path,
            model_name=model_name,
            client=client,
        )
    except Exception as exc:
        if enable_fallback and fallback_model and _resolve_target_is_ollama(fallback_model, env=env):
            fb_res, _ = _execute_fallback_model(
                user_input,
                failed_model=model_name,
                exc=exc,
                system_instruction=system_instruction,
                workspace_path=workspace_path,
                fallback_model=fallback_model,
                client=client,
                http_client=http_client,
                env=env,
                stream=False,
            )
            if fb_res is not None:
                return fb_res
        raise


def stream_hybrid_llm_wrapper(
    user_input: str,
    workspace_path: Optional[str] = None,
    file_context: Optional[str] = None,
    target_files: Optional[list[str]] = None,
    model_name: str = DEFAULT_GEMINI_MODEL,
    client: Any = None,
    *,
    http_client: Any = None,
    env: Optional[dict[str, str]] = None,
    fallback_model: Optional[str] = DEFAULT_GEMINI_MODEL,
    enable_fallback: bool = True,
    timeout_seconds: Optional[float] = None,
    max_retries: int = 2,
    retry_backoff_seconds: float = 0.25,
) -> Iterator[dict[str, Any]]:
    """
    Streaming interface normalizing `reasoning`, `text`, `media`, and `done`
    events across local Ollama (`/api/chat`), remote `opencode/big-pickle`, and Gemini paths.
    """
    combined_context = _assemble_mcp_context(
        user_input,
        workspace_path=workspace_path,
        file_context=file_context,
        target_files=target_files,
    )
    system_instruction = build_tiered_media_system_instruction(combined_context)

    if _resolve_target_is_ollama(model_name, env=env):
        _validate_ollama_chat_model(model_name, env=env)
        try:
            yield from stream_ollama_chat(
                user_input,
                system_instruction=system_instruction,
                model_name=model_name,
                workspace_path=workspace_path,
                timeout_seconds=timeout_seconds,
                env=env,
                http_client=http_client,
                media_client=client,
            )
            return
        except ProviderError as exc:
            if enable_fallback and fallback_model and not _resolve_target_is_ollama(fallback_model, env=env):
                fb_res, _ = _execute_fallback_model(
                    user_input,
                    failed_model=model_name,
                    exc=exc,
                    system_instruction=system_instruction,
                    workspace_path=workspace_path,
                    fallback_model=fallback_model,
                    client=client,
                    http_client=http_client,
                    env=env,
                    stream=False,
                )
                if fb_res is not None:
                    if fb_res.get("reasoning_content"):
                        yield {"type": "reasoning", "delta": fb_res["reasoning_content"]}
                    if fb_res.get("text"):
                        yield {"type": "text", "delta": fb_res["text"]}
                    if fb_res.get("media"):
                        yield {"type": "media", "media": fb_res["media"]}
                    yield {"type": "done", "result": fb_res}
                    return
            raise

    if is_big_pickle_model(model_name, env=env):
        effective_timeout = float(timeout_seconds if timeout_seconds is not None else 45.0)
        try:
            result = call_big_pickle_chat_completions(
                user_input,
                system_instruction=system_instruction,
                model_name=model_name,
                workspace_path=workspace_path,
                stream=True,
                timeout_seconds=effective_timeout,
                max_retries=max_retries,
                retry_backoff_seconds=retry_backoff_seconds,
                env=env,
                http_client=http_client,
                media_client=client,
            )
        except ProviderError as exc:
            if enable_fallback:
                fb_res, fb_stream = _execute_fallback_model(
                    user_input,
                    failed_model=model_name,
                    exc=exc,
                    system_instruction=system_instruction,
                    workspace_path=workspace_path,
                    fallback_model=fallback_model,
                    client=client,
                    http_client=http_client,
                    env=env,
                    stream=True,
                )
                if fb_stream is not None:
                    yield from fb_stream
                    return
                if fb_res is not None:
                    result = fb_res
                else:
                    raise
            else:
                raise
    else:
        try:
            result = _run_gemini_with_media(
                user_input,
                system_instruction=system_instruction,
                workspace_path=workspace_path,
                model_name=model_name,
                client=client,
            )
        except Exception as exc:
            if enable_fallback and fallback_model and _resolve_target_is_ollama(fallback_model, env=env):
                _, fb_stream = _execute_fallback_model(
                    user_input,
                    failed_model=model_name,
                    exc=exc,
                    system_instruction=system_instruction,
                    workspace_path=workspace_path,
                    fallback_model=fallback_model,
                    client=client,
                    http_client=http_client,
                    env=env,
                    stream=True,
                )
                if fb_stream is not None:
                    yield from fb_stream
                    return
            raise

    if result.get("reasoning_content"):
        yield {"type": "reasoning", "delta": result["reasoning_content"]}
    if result.get("text"):
        yield {"type": "text", "delta": result["text"]}
    if result.get("media"):
        yield {"type": "media", "media": result["media"]}
    yield {"type": "done", "result": result}


def hybrid_llm_wrapper(
    user_input: str,
    workspace_path: Optional[str] = None,
    file_context: Optional[str] = None,
    target_files: Optional[list[str]] = None,
    model_name: str = DEFAULT_GEMINI_MODEL,
    *,
    client: Any = None,
    http_client: Any = None,
    env: Optional[dict[str, str]] = None,
    fallback_model: Optional[str] = DEFAULT_GEMINI_MODEL,
    enable_fallback: bool = True,
) -> str:
    """Backward-compatible text wrapper preserving previous function signature."""
    result = hybrid_llm_wrapper_with_media(
        user_input=user_input,
        workspace_path=workspace_path,
        file_context=file_context,
        target_files=target_files,
        model_name=model_name,
        client=client,
        http_client=http_client,
        env=env,
        fallback_model=fallback_model,
        enable_fallback=enable_fallback,
    )
    return str(result.get("text", ""))
