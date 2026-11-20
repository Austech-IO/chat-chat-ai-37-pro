"""
Austech AI — Local Filesystem MCP Server ("Working Sparks")
Provides persistent folder-tree indexing, safe file reading, and local media discovery tools over Model Context Protocol.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Callable, Iterable
from urllib.parse import quote

try:
    from mcp.server.fastmcp import FastMCP
except ImportError:  # pragma: no cover - lightweight fallback when mcp SDK isn't installed locally
    class FastMCP:  # type: ignore[no-redef]
        def __init__(self, name: str) -> None:
            self.name = name

        def tool(self) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
            def decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
                return fn

            return decorator

        def run(self) -> None:
            raise RuntimeError("Install the 'mcp' package to run LocalFileServer over stdio.")


mcp = FastMCP("LocalFileServer")

IGNORED_DIRS = {
    "node_modules",
    ".git",
    ".svn",
    ".hg",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "coverage",
    "__pycache__",
    ".pytest_cache",
    ".turbo",
    ".cache",
    ".vscode",
    ".idea",
    "vendor",
    "bin",
    "obj",
}

IGNORED_FILES = {
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "bun.lockb",
    ".DS_Store",
    "Thumbs.db",
    ".env",
    ".env.local",
    ".env.production",
}

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"}
VIDEO_EXTENSIONS = {".mp4", ".webm", ".mov"}
MEDIA_EXTENSIONS = IMAGE_EXTENSIONS | VIDEO_EXTENSIONS

MEDIA_MIME_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
}

MAX_FILE_BYTES = 1_000_000  # 1 MB safety limit per text file read


def _is_ignored_dir(name: str) -> bool:
    return name in IGNORED_DIRS or name.startswith(".")


def _is_ignored_file(name: str) -> bool:
    if name == ".env.example":
        return False
    return name in IGNORED_FILES or name.startswith(".")


def _resolve_safe_path(target_path: str, base_root: str | None = None) -> Path:
    resolved = Path(target_path).expanduser().resolve()
    if base_root:
        root_resolved = Path(base_root).expanduser().resolve()
        if resolved != root_resolved and root_resolved not in resolved.parents:
            raise ValueError(f"Path '{target_path}' escapes authorized workspace root '{root_resolved}'.")
    return resolved


def _walk_allowed_files(root: Path, max_files: int = 500) -> Iterable[Path]:
    count = 0
    for current_dir, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not _is_ignored_dir(d))
        for filename in sorted(filenames):
            if _is_ignored_file(filename):
                continue
            yield Path(current_dir) / filename
            count += 1
            if count >= max_files:
                return


@mcp.tool()
def read_folder_structure(path: str) -> str:
    """Scans the uploaded or local folder structure cleanly, skipping node_modules, hidden files, and locks."""
    root = _resolve_safe_path(path)
    if not root.exists():
        return f"Error: Path '{path}' does not exist."
    if not root.is_dir():
        return f"Error: Path '{path}' is not a directory."

    lines: list[str] = [f"{root.name}/"]
    file_count = 0

    for current_dir, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not _is_ignored_dir(d))
        rel_dir = Path(current_dir).relative_to(root)
        depth = 0 if rel_dir == Path(".") else len(rel_dir.parts)
        indent = "  " * depth

        if rel_dir != Path("."):
            lines.append(f"{'  ' * (depth - 1)}├── {rel_dir.name}/")

        for filename in sorted(filenames):
            if _is_ignored_file(filename):
                continue
            lines.append(f"{indent}├── {filename}")
            file_count += 1
            if file_count >= 500:
                lines.append(f"{indent}└── ... (truncated after 500 files)")
                return "\n".join(lines)

    if file_count == 0:
        lines.append("  (no readable non-ignored files found)")

    return "\n".join(lines)


@mcp.tool()
def read_file_content(file_path: str, base_root: str | None = None) -> str:
    """Reads the UTF-8 contents of a specific file within the workspace safely."""
    try:
        resolved = _resolve_safe_path(file_path, base_root=base_root)
    except ValueError as exc:
        return f"Error: {exc}"

    if not resolved.exists() or not resolved.is_file():
        return f"Error: File '{file_path}' not found."
    if _is_ignored_file(resolved.name):
        return f"Error: Access to '{resolved.name}' is restricted."
    if resolved.stat().st_size > MAX_FILE_BYTES:
        return f"Error: File '{file_path}' exceeds {MAX_FILE_BYTES} bytes limit."

    try:
        return resolved.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return f"Error reading file '{file_path}': binary or non-UTF-8 content."
    except Exception as exc:
        return f"Error reading file '{file_path}': {exc}"


@mcp.tool()
def search_workspace_sparks(path: str, query: str, top_k: int = 5) -> str:
    """Searches indexed text files inside a workspace folder by query terms and returns relevant excerpts."""
    root = _resolve_safe_path(path)
    if not root.exists() or not root.is_dir():
        return f"Error: Directory '{path}' does not exist."

    terms = [t.lower() for t in query.split() if len(t) >= 2]
    if not terms:
        return read_folder_structure(path)

    scored: list[tuple[int, Path, str]] = []
    for file_path in _walk_allowed_files(root):
        if file_path.stat().st_size > MAX_FILE_BYTES:
            continue
        try:
            content = file_path.read_text(encoding="utf-8")
        except Exception:
            continue

        haystack = f"{file_path.relative_to(root)}\n{content}".lower()
        score = sum(haystack.count(term) for term in terms)
        if score > 0:
            scored.append((score, file_path, content[:2400]))

    scored.sort(key=lambda item: item[0], reverse=True)
    if not scored:
        return "No matching sparks found for query."

    blocks: list[str] = []
    for score, file_path, excerpt in scored[:top_k]:
        rel = file_path.relative_to(root)
        blocks.append(f"[SPARK | File: {rel} | Relevance Score: {score}]\n{excerpt}")

    return "\n\n---\n\n".join(blocks)


@mcp.tool()
def mcp_find_media(
    path: str = ".",
    query: str = "",
    media_type: str = "all",
    limit: int = 8,
    base_root: str | None = None,
) -> list[dict[str, str]]:
    """
    Tier 1 Media Tool: Searches allowed workspace directories for matching images
    (.png, .jpg, .jpeg, .webp, .gif, .svg) and videos (.mp4, .webm, .mov) and returns
    normalized media items backed by /api/mcp/media?path=... without exposing host paths.
    """
    try:
        root = _resolve_safe_path(path, base_root=base_root)
    except ValueError:
        return []

    if not root.exists() or not root.is_dir():
        return []

    cwd_root = Path(base_root).expanduser().resolve() if base_root else Path(os.getcwd()).resolve()
    terms = [t.lower() for t in query.split() if len(t) >= 2]
    requested_type = (media_type or "all").lower()

    candidates: list[tuple[int, Path, str, str, str]] = []
    for file_path in _walk_allowed_files(root, max_files=800):
        ext = file_path.suffix.lower()
        if ext not in MEDIA_EXTENSIONS:
            continue

        item_type = "video" if ext in VIDEO_EXTENSIONS else "image"
        if requested_type in ("image", "video") and item_type != requested_type:
            continue

        # Build safe workspace-relative path instead of exposing raw OS prefix
        try:
            safe_rel = file_path.relative_to(cwd_root).as_posix()
        except ValueError:
            safe_rel = file_path.relative_to(root).as_posix()

        haystack = safe_rel.lower()
        score = sum(haystack.count(term) for term in terms) if terms else 1
        if terms and score == 0:
            continue

        mime_type = MEDIA_MIME_TYPES.get(ext, "application/octet-stream")
        candidates.append((score, file_path, safe_rel, item_type, mime_type))

    candidates.sort(key=lambda entry: (entry[0], -len(entry[2])), reverse=True)

    results: list[dict[str, str]] = []
    for _score, file_path, safe_rel, item_type, mime_type in candidates[: max(1, min(limit, 24))]:
        results.append(
            {
                "type": item_type,
                "url": f"/api/mcp/media?path={quote(safe_rel, safe='/')}",
                "title": file_path.name,
                "source": "mcp",
                "mimeType": mime_type,
            }
        )
    return results


if __name__ == "__main__":
    mcp.run()
