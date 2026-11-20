"""
Austech AI — LLM Provider Configuration
Manages both remote/external API providers (Gemini, OpenCode big-pickle)
and local Ollama models (`http://localhost:11434`), cleanly distinguishing
chat/code models from embedding-only models.
"""

from __future__ import annotations

import os
from dataclasses import asdict, dataclass
from typing import Any, Optional

DEFAULT_BIG_PICKLE_BASE_URL = "https://opencode.ai/zen/v1"
DEFAULT_BIG_PICKLE_MODEL = "big-pickle"
BIG_PICKLE_MODEL_ALIASES = {"big-pickle", "opencode/big-pickle"}

DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434"
DEFAULT_OLLAMA_CHAT_MODEL = "qwen3.5:4b"
DEFAULT_OLLAMA_EMBED_MODEL = "nomic-embed-text:latest"
DEFAULT_OLLAMA_TIMEOUT_SECONDS = 120.0

OLLAMA_KNOWN_CHAT_MODELS = (
    "qwen3.5:4b",
    "gemma3:4b",
    "qwen2.5-coder:7b",
    "llama3.2:3b",
    "glm-5.3-flash:cloud",
)

OLLAMA_EMBEDDING_ONLY_MODELS = (
    "nomic-embed-text:latest",
    "nomic-embed-text",
    "mxbai-embed-large:latest",
    "mxbai-embed-large",
    "all-minilm:latest",
    "all-minilm",
    "snowflake-arctic-embed:latest",
    "bge-m3:latest",
    "bge-large:latest",
    "embeddinggemma:latest",
)

_EMBEDDING_NAME_MARKERS = (
    "nomic-embed",
    "mxbai-embed",
    "all-minilm",
    "snowflake-arctic-embed",
    "embeddinggemma",
    "bge-m3",
    "bge-large",
    "bge-small",
    "-embed",
    "embed-",
)


@dataclass(frozen=True)
class RemoteProviderConfig:
    id: str
    model: str
    provider: str
    base_url: str
    api_key_env: str
    is_local: bool
    is_ollama: bool
    supports_reasoning: bool
    supports_tools: bool
    context_window: int
    configured: bool

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def get_big_pickle_config(env: Optional[dict[str, str]] = None) -> dict[str, Any]:
    """Reads BIG_PICKLE_* environment config and returns normalized metadata."""
    source_env = env if env is not None else os.environ
    api_key = (source_env.get("BIG_PICKLE_API_KEY") or "").strip()
    base_url = (
        source_env.get("BIG_PICKLE_BASE_URL") or DEFAULT_BIG_PICKLE_BASE_URL
    ).strip().rstrip("/")
    model = (
        source_env.get("BIG_PICKLE_MODEL") or DEFAULT_BIG_PICKLE_MODEL
    ).strip()

    return {
        "id": "opencode/big-pickle",
        "model": model or DEFAULT_BIG_PICKLE_MODEL,
        "aliases": ["big-pickle", "opencode/big-pickle"],
        "provider": "opencode",
        "base_url": base_url or DEFAULT_BIG_PICKLE_BASE_URL,
        "api_key": api_key,
        "configured": bool(api_key),
        "is_local": False,
        "is_ollama": False,
        "supports_reasoning": True,
        "supports_tools": True,
        "context_window": 200000,
    }


def is_big_pickle_model(
    model_name: Optional[str],
    env: Optional[dict[str, str]] = None,
) -> bool:
    """Returns True when model_name targets opencode/big-pickle or big-pickle."""
    if not model_name or not isinstance(model_name, str):
        return False
    normalized = model_name.strip().lower()
    cfg = get_big_pickle_config(env)
    return normalized in BIG_PICKLE_MODEL_ALIASES or normalized == cfg["model"].lower()


def resolve_big_pickle_wire_model(
    model_name: Optional[str],
    env: Optional[dict[str, str]] = None,
) -> str:
    """Normalizes opencode/big-pickle -> big-pickle (or configured BIG_PICKLE_MODEL) for /chat/completions."""
    cfg = get_big_pickle_config(env)
    if not model_name or not model_name.strip():
        return str(cfg["model"])
    lowered = model_name.strip().lower()
    if lowered in BIG_PICKLE_MODEL_ALIASES:
        return str(cfg["model"])
    if lowered.startswith("opencode/"):
        return model_name.strip()[len("opencode/"):]
    return model_name.strip()


def get_ollama_config(env: Optional[dict[str, str]] = None) -> dict[str, Any]:
    """Reads OLLAMA_* environment config (including optional WSL host bridge) with sensible defaults."""
    source_env = env if env is not None else os.environ
    explicit_base = (source_env.get("OLLAMA_BASE_URL") or "").strip()
    wsl_bridge_host = (
        source_env.get("OLLAMA_WSL_HOST") or source_env.get("WSL_HOST_IP") or ""
    ).strip()

    if explicit_base:
        base_url = explicit_base.rstrip("/")
    elif wsl_bridge_host:
        base_url = f"http://{wsl_bridge_host}:11434"
    else:
        base_url = DEFAULT_OLLAMA_BASE_URL

    default_model = (
        source_env.get("OLLAMA_DEFAULT_MODEL") or DEFAULT_OLLAMA_CHAT_MODEL
    ).strip()
    embed_model = (
        source_env.get("OLLAMA_EMBED_MODEL") or DEFAULT_OLLAMA_EMBED_MODEL
    ).strip()

    raw_timeout = (source_env.get("OLLAMA_TIMEOUT") or "").strip()
    try:
        timeout_seconds = float(raw_timeout) if raw_timeout else DEFAULT_OLLAMA_TIMEOUT_SECONDS
        if timeout_seconds <= 0:
            timeout_seconds = DEFAULT_OLLAMA_TIMEOUT_SECONDS
    except ValueError:
        timeout_seconds = DEFAULT_OLLAMA_TIMEOUT_SECONDS

    chat_models: list[str] = []
    for m in (default_model, *OLLAMA_KNOWN_CHAT_MODELS):
        if m and m not in chat_models and not is_ollama_embedding_model(m, env=source_env):
            chat_models.append(m)

    return {
        "provider": "ollama",
        "base_url": base_url,
        "default_model": default_model or DEFAULT_OLLAMA_CHAT_MODEL,
        "embed_model": embed_model or DEFAULT_OLLAMA_EMBED_MODEL,
        "timeout_seconds": timeout_seconds,
        "is_local": True,
        "is_ollama": True,
        "chat_models": chat_models,
        "embedding_models": [embed_model or DEFAULT_OLLAMA_EMBED_MODEL],
    }


def strip_ollama_prefix(model_name: Optional[str]) -> str:
    if not model_name or not isinstance(model_name, str):
        return ""
    trimmed = model_name.strip()
    if trimmed.lower().startswith("ollama/"):
        return trimmed[len("ollama/"):].strip()
    return trimmed


def is_ollama_embedding_model(
    model_name: Optional[str],
    env: Optional[dict[str, str]] = None,
    details: Optional[dict[str, Any]] = None,
) -> bool:
    """Returns True for embedding-only Ollama models such as nomic-embed-text:latest."""
    if not model_name or not isinstance(model_name, str):
        return False
    bare = strip_ollama_prefix(model_name).lower()
    if not bare:
        return False

    source_env = env if env is not None else os.environ
    configured_embed = (
        source_env.get("OLLAMA_EMBED_MODEL") or DEFAULT_OLLAMA_EMBED_MODEL
    ).strip().lower()
    if bare == configured_embed or bare == strip_ollama_prefix(configured_embed):
        return True

    if bare in {m.lower() for m in OLLAMA_EMBEDDING_ONLY_MODELS}:
        return True

    if any(marker in bare for marker in _EMBEDDING_NAME_MARKERS):
        return True

    if details and isinstance(details, dict):
        family = str(details.get("family") or "").lower()
        families = [str(f).lower() for f in (details.get("families") or [])]
        if "bert" in family or any("bert" in f for f in families):
            return True

    return False


def is_ollama_model(
    model_name: Optional[str],
    env: Optional[dict[str, str]] = None,
    discovered_models: Optional[list[str]] = None,
) -> bool:
    """
    Returns True when model_name explicitly uses the `ollama/` prefix,
    matches a known local Ollama chat/embedding model, or was discovered via `/api/tags`.
    """
    if not model_name or not isinstance(model_name, str):
        return False
    trimmed = model_name.strip()
    lowered = trimmed.lower()
    if not lowered:
        return False
    if lowered == "ollama" or lowered.startswith("ollama/"):
        return True

    cfg = get_ollama_config(env)
    known = {
        cfg["default_model"].lower(),
        cfg["embed_model"].lower(),
        *(m.lower() for m in OLLAMA_KNOWN_CHAT_MODELS),
        *(m.lower() for m in OLLAMA_EMBEDDING_ONLY_MODELS),
    }
    if discovered_models:
        known.update(strip_ollama_prefix(m).lower() for m in discovered_models if m)

    return lowered in known


def resolve_ollama_wire_model(
    model_name: Optional[str],
    env: Optional[dict[str, str]] = None,
) -> str:
    """Strips `ollama/` prefix and defaults bare/empty values to OLLAMA_DEFAULT_MODEL."""
    cfg = get_ollama_config(env)
    bare = strip_ollama_prefix(model_name)
    if not bare or bare.lower() == "ollama":
        return str(cfg["default_model"])
    return bare


def build_ollama_model_metadata(
    model_name: str,
    *,
    env: Optional[dict[str, str]] = None,
    discovered: bool = False,
    size: Optional[int] = None,
    modified_at: Optional[str] = None,
    details: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Produces normalized metadata for a local Ollama chat or embedding model."""
    cfg = get_ollama_config(env)
    wire_model = strip_ollama_prefix(model_name)
    embedding_only = is_ollama_embedding_model(wire_model, env=env, details=details)
    return {
        "id": f"ollama/{wire_model}",
        "model": wire_model,
        "provider": "ollama",
        "base_url": cfg["base_url"],
        "is_local": True,
        "is_ollama": True,
        "is_embedding_only": embedding_only,
        "capability": "embedding" if embedding_only else "chat",
        "supports_chat": not embedding_only,
        "supports_embeddings": embedding_only,
        "supports_tools": not embedding_only,
        "supports_reasoning": any(
            k in wire_model.lower() for k in ("qwen3", "deepseek-r1", "qwq", "glm-5")
        ),
        "context_window": 32768 if not embedding_only else 8192,
        "discovered": discovered,
        "configured": True,
        "size": size,
        "modified_at": modified_at,
        "details": details or {},
    }


def get_remote_provider_registry(
    env: Optional[dict[str, str]] = None,
) -> list[dict[str, Any]]:
    """
    Returns metadata for remote/external providers only.
    Intentionally excludes local Ollama (`ollama list`) models.
    """
    source_env = env if env is not None else os.environ
    gemini_configured = bool((source_env.get("GEMINI_API_KEY") or "").strip())
    bp_cfg = get_big_pickle_config(source_env)

    providers = [
        RemoteProviderConfig(
            id="gemini/hybrid-mcp",
            model="gemini-4-hydrogen",
            provider="google",
            base_url="https://generativelanguage.googleapis.com",
            api_key_env="GEMINI_API_KEY",
            is_local=False,
            is_ollama=False,
            supports_reasoning=True,
            supports_tools=True,
            context_window=1000000,
            configured=gemini_configured,
        ).to_dict(),
        RemoteProviderConfig(
            id="opencode/big-pickle",
            model=bp_cfg["model"],
            provider="opencode",
            base_url=bp_cfg["base_url"],
            api_key_env="BIG_PICKLE_API_KEY",
            is_local=False,
            is_ollama=False,
            supports_reasoning=True,
            supports_tools=True,
            context_window=200000,
            configured=bp_cfg["configured"],
        ).to_dict(),
    ]
    return providers


def get_local_ollama_default_registry(
    env: Optional[dict[str, str]] = None,
) -> list[dict[str, Any]]:
    """Returns default local Ollama chat/code & embedding model descriptors."""
    cfg = get_ollama_config(env)
    entries = [
        build_ollama_model_metadata(m, env=env, discovered=False)
        for m in cfg["chat_models"]
    ]
    for emb in cfg["embedding_models"]:
        entries.append(build_ollama_model_metadata(emb, env=env, discovered=False))
    return entries
