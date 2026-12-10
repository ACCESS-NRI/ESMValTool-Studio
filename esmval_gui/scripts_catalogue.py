"""A small, local catalogue of diagnostic scripts used by shipped recipes."""

from __future__ import annotations

import ast
import json
from collections import Counter
from functools import lru_cache
from pathlib import Path

import yaml
from pygments import format as format_tokens
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name

from .recipes import list_recipes

SCRIPT_EXTENSIONS = {".py": "Python", ".ncl": "NCL", ".r": "R"}
MAX_SOURCE_BYTES = 512_000


def highlight_source(source: str, language: str) -> list[str]:
    """Return escaped, independently wrapped HTML lines for the code viewer."""
    if not source:
        return []
    lexer = get_lexer_by_name(language.lower())
    # Bypass lexer preprocessing to retain blank lines, tabs and any UTF-8 BOM.
    tokens = ((token, value) for _, token, value in lexer.get_tokens_unprocessed(source))
    highlighted = format_tokens(tokens, HtmlFormatter(nowrap=True, classprefix="syntax-"))
    # HtmlFormatter ends each line with a newline, including an unterminated last line.
    return highlighted.removesuffix("\n").split("\n")


def read_source(root: Path | None, relative: str, copies_root: Path | None = None,
                *, referenced_paths: frozenset[str] = frozenset()) -> dict:
    """Read installed code, a local copy, or an authorized saved-run reference."""
    if root is None and copies_root is None and not referenced_paths:
        raise FileNotFoundError("No local ESMValTool recipe collection is configured.")
    if not relative or "\x00" in relative:
        raise ValueError("Choose a diagnostic script path.")
    scripts_root = (root.parent / "diag_scripts").resolve() if root else None
    path = ((scripts_root / relative) if scripts_root else Path(relative)).resolve()
    local_copy = copies_root is not None and path.is_relative_to(copies_root.resolve())
    installed = scripts_root is not None and path.is_relative_to(scripts_root)
    # Only server-verified saved recipes can authorize an exact external path.
    # Never authorize its parent directory or paths supplied in editable YAML.
    external = not local_copy and not installed
    if external and not (Path(relative).is_absolute() and relative in referenced_paths):
        raise ValueError("Script path must stay inside the diagnostic scripts directory.")
    language = SCRIPT_EXTENSIONS.get(path.suffix.lower())
    if language is None:
        raise ValueError("Only Python, NCL and R diagnostic scripts can be viewed.")
    if not path.is_file():
        raise FileNotFoundError("The script referenced by this run is unavailable. Check its path and ARE Storage mounts."
                                if external else "Script is not available in the local ESMValTool installation.")
    with path.open("rb") as file:
        content = file.read(MAX_SOURCE_BYTES + 1)
    result = source_content(content, str(path))
    if external:
        origin = Path(relative).name
    else:
        origin = path.relative_to(scripts_root).as_posix() if not local_copy else relative
    if local_copy:
        metadata = path.with_suffix(path.suffix + '.origin.json')
        if metadata.is_file():
            origin = json.loads(metadata.read_text())['origin_path']
    return {**result, "path": relative, "origin_path": origin, "local_copy": local_copy, "external_reference": external}


def source_content(content: bytes, path: str) -> dict:
    """Describe bounded source bytes without importing or executing them."""
    language = SCRIPT_EXTENSIONS.get(Path(path).suffix.lower())
    if language is None:
        raise ValueError("Only Python, NCL and R diagnostic scripts can be viewed.")
    if len(content) > MAX_SOURCE_BYTES:
        raise ValueError("Script is too large to display (500 KB limit).")
    try:
        source = content.decode("utf-8")
    except UnicodeError as exc:
        raise ValueError("Script is not UTF-8 text.") from exc
    source = source.replace("\r\n", "\n").replace("\r", "\n")
    highlighted_lines = highlight_source(source, language)
    documentation = ''
    if language == 'Python':
        try:
            documentation = ast.get_docstring(ast.parse(source)) or ''
        except SyntaxError:
            pass
    return {"path": path,
            "language": language, "source": source, "documentation": documentation,
            "line_count": len(highlighted_lines), "highlighted_lines": highlighted_lines}


@lru_cache(maxsize=2)
def catalogue(root: Path | None) -> list[dict]:
    if root is None:
        return []
    scripts_root = (root.parent / "diag_scripts").resolve()
    if not scripts_root.is_dir():
        return []
    usage: Counter[str] = Counter()
    for entry in list_recipes(root):
        try:
            recipe = yaml.safe_load((root / entry["path"]).read_text(encoding="utf-8")) or {}
        except (OSError, yaml.YAMLError):
            continue
        diagnostics = recipe.get("diagnostics") or {}
        if not isinstance(diagnostics, dict):
            continue
        for diagnostic in diagnostics.values():
            if not isinstance(diagnostic, dict) or not isinstance(diagnostic.get("scripts"), dict):
                continue
            for script in diagnostic["scripts"].values():
                if isinstance(script, dict) and isinstance(script.get("script"), str):
                    usage[script["script"]] += 1
    output = []
    for name, count in usage.items():
        path = (scripts_root / name).resolve()
        if not path.is_relative_to(scripts_root) or not path.is_file():
            continue
        summary = ""
        if path.suffix == ".py" and path.stat().st_size < 200_000:
            try:
                summary = (ast.get_docstring(ast.parse(path.read_text(encoding="utf-8"))) or "").strip().split("\n\n", 1)[0]
                summary = " ".join(summary.split())[:220]
            except (OSError, SyntaxError, UnicodeError):
                pass
        output.append({"path": name, "summary": summary, "used_by": count})
    return sorted(output, key=lambda item: (-item["used_by"], item["path"]))


def search(root: Path | None, query: str = "") -> dict:
    items = catalogue(root)
    needle = query.casefold().strip()
    matching = [item for item in items if needle in item["path"].casefold() or needle in item["summary"].casefold()]
    return {"scripts": matching[:40], "total": len(matching), "source": str(root.parent / "diag_scripts") if root else None}
