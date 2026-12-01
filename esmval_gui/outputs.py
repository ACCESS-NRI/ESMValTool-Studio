"""Bounded browsing of one registered ARE job's output directory."""

from __future__ import annotations

import os
import base64
import hashlib
import hmac
from html import escape
from html.parser import HTMLParser
import posixpath
import time
from pathlib import Path, PurePosixPath
import stat
from urllib.parse import unquote, urlsplit

from . import auth, remote


MAX_FILES = 1000
MAX_ENTRIES = 10000
MAX_PREVIEW_BYTES = 25 * 1024 * 1024
MAX_TEXT_BYTES = 200_000
MAX_REPORT_IMAGE_BYTES = 100 * 1024 * 1024
IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
               ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml"}
TEXT_SUFFIXES = {".txt", ".log", ".yml", ".yaml", ".json", ".csv", ".tsv", ".xml", ".ncl", ".r", ".py"}


def root_for(record: dict) -> Path:
    if remote.execution_mode() != "local" or record.get("transport") != "local":
        raise ValueError("Output previews are available for jobs submitted from ARE.")
    run = Path(record["remote_dir"])
    root = run / "output"
    if not run.is_absolute() or root.is_symlink():
        raise ValueError("Invalid output directory")
    return root.resolve()


def kind_for(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in IMAGE_TYPES:
        return "image"
    if suffix == ".pdf":
        return "pdf"
    if suffix in {".html", ".htm"}:
        return "html"
    if suffix in TEXT_SUFFIXES:
        return "text"
    return "data"


def list_files(record: dict) -> dict:
    try:
        root = root_for(record)
    except ValueError as exc:
        return {"available": False, "files": [], "detail": str(exc)}
    result = {"available": True, "root": str(root), "files": [], "truncated": False}
    if not root.exists():
        result["detail"] = "No outputs yet. Refresh after the job starts writing results."
        return result
    stack = [(root, 0)]
    visited = 0
    while stack:
        directory, depth = stack.pop()
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    visited += 1
                    if visited > MAX_ENTRIES or len(result["files"]) >= MAX_FILES:
                        result["truncated"] = True
                        stack.clear()
                        break
                    if entry.is_symlink():
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        if depth < 12:
                            stack.append((Path(entry.path), depth + 1))
                        else:
                            result["truncated"] = True
                    elif entry.is_file(follow_symlinks=False):
                        path = Path(entry.path)
                        info = entry.stat(follow_symlinks=False)
                        result["files"].append({"path": path.relative_to(root).as_posix(),
                                                "name": path.name, "size": info.st_size,
                                                "kind": kind_for(path), "modified": info.st_mtime})
        except OSError as exc:
            result["detail"] = f"Some outputs could not be read: {exc.strerror}. Check ARE Storage mounts and permissions."
    result["files"].sort(key=lambda item: (item["kind"] not in ("image", "pdf"), item["path"]))
    result["reports"] = sorted(
        [item["path"] for item in result["files"] if item["kind"] == "html"],
        key=lambda path: (Path(path).name.lower() != "index.html", len(Path(path).parts), path),
    )
    return result


def report_ticket(run_id: str, expires: int | None = None) -> str:
    """One-hour read-only capability, restricted to a single run's outputs."""
    if expires is None:
        expires = int(time.time()) + 3600
    signature = hmac.new(auth.ACCESS_TOKEN.encode(), f"report:{run_id}:{expires}".encode(), hashlib.sha256).hexdigest()
    return f"{expires}.{signature}"


def valid_report_ticket(run_id: str, ticket: str) -> bool:
    try:
        expires = int(ticket.split(".", 1)[0])
        return expires > time.time() and hmac.compare_digest(ticket, report_ticket(run_id, expires))
    except (ValueError, OverflowError, TypeError):
        return False


def resolve_file(record: dict, relative: str, *, allow_directory: bool = False) -> Path:
    root = root_for(record)
    parts = PurePosixPath(relative).parts
    if not parts or relative.startswith("/") or "\\" in relative or "\0" in relative or any(part in (".", "..") for part in parts):
        raise ValueError("Choose a file inside this run's output directory")
    path = root
    for part in parts:
        path = path / part
        if path.is_symlink():
            raise ValueError("Symbolic links cannot be opened as run outputs")
    mode = path.stat().st_mode
    if not path.resolve().is_relative_to(root) or not (stat.S_ISREG(mode) or (allow_directory and stat.S_ISDIR(mode))):
        raise ValueError("Choose a regular output file")
    return path


def render_report(record: dict, relative: str) -> str:
    """Embed local figures so the sandbox needs no authenticated subrequests.

    An opaque sandbox origin makes even relative image requests cross-site.
    ARE/Jupyter's SameSite login cookies are then omitted, so the proxy returns
    its login page instead of the figure. Keep the sandbox and embed only images
    resolved through the same per-run containment checks as output downloads.
    """
    target = resolve_file(record, relative)
    with target.open("rb") as handle:
        raw = handle.read(MAX_PREVIEW_BYTES + 1)
    if len(raw) > MAX_PREVIEW_BYTES:
        raise ValueError("This HTML report exceeds the 25 MB preview limit. Use Download instead.")
    source = raw.decode("utf-8", errors="replace")
    parser = _ReportImages(record, relative, source)
    parser.feed(source)
    parser.close()
    return parser.render()


class _ReportImages(HTMLParser):
    def __init__(self, record: dict, relative: str, source: str):
        super().__init__(convert_charrefs=False)
        self.record = record
        self.directory = posixpath.dirname(relative)
        self.source = source
        self.line_offsets = [0]
        for index, char in enumerate(source):
            if char == "\n":
                self.line_offsets.append(index + 1)
        self.replacements = []
        self.remaining = MAX_REPORT_IMAGE_BYTES
        self.images = 0
        self.unavailable = 0

    def handle_starttag(self, tag, attrs):
        if tag != "img":
            return
        src = dict(attrs).get("src")
        if not src:
            return
        try:
            url = urlsplit(src)
            if url.scheme or url.netloc or not url.path or url.path.startswith("/"):
                return
            path = unquote(url.path)
            if path.startswith("/") or "\\" in path or "\0" in path:
                raise ValueError("Invalid image path")
            relative = posixpath.normpath(posixpath.join(self.directory, path))
            image = resolve_file(self.record, relative)
            media_type = IMAGE_TYPES.get(image.suffix.lower())
            if media_type is None:
                return
            self.images += 1
            limit = min(MAX_PREVIEW_BYTES, self.remaining)
            if self.images > MAX_FILES or image.stat().st_size > limit:
                raise ValueError("Report image limit reached")
            with image.open("rb") as handle:
                data = handle.read(limit + 1)
            if len(data) > limit:
                raise ValueError("Report image limit reached")
            self.remaining -= len(data)
            embedded = f"data:{media_type};base64," + base64.b64encode(data).decode("ascii")
            if url.fragment:
                embedded += "#" + url.fragment
        except (ValueError, OSError):
            # One missing/oversized figure must not hide the rest of the report.
            self.unavailable += 1
            return
        attributes = []
        for name, value in attrs:
            if name == "src":
                value = embedded
            attributes.append(name if value is None else f'{name}="{escape(value, quote=True)}"')
        line, column = self.getpos()
        start = self.line_offsets[line - 1] + column
        self.replacements.append((start, start + len(self.get_starttag_text()),
                                  "<img " + " ".join(attributes) + ">"))

    def render(self):
        # Preserve scripts, filters, captions and links byte-for-byte; only img
        # start tags change. Do not rewrite apparent tags inside script/comments.
        parts = []
        cursor = 0
        for start, end, replacement in self.replacements:
            parts.extend((self.source[cursor:start], replacement))
            cursor = end
        parts.append(self.source[cursor:])
        if self.unavailable:
            parts.append(f'<p role="status">{self.unavailable} report image(s) could not be embedded '
                         '(missing, inaccessible or above the preview limit). '
                         'Use Studio’s Files view to inspect or download them.</p>')
        return "".join(parts)
