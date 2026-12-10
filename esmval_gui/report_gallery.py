"""Extract report content as data; never execute or serve report markup in Studio."""

from html.parser import HTMLParser
from pathlib import Path
import posixpath
from urllib.parse import unquote, urlsplit

from . import outputs


class Node:
    def __init__(self, tag="", attrs=(), parent=None):
        self.tag, self.attrs, self.parent = tag, dict(attrs), parent
        self.depth = parent.depth + 1 if parent else 0
        self.children = []

    def walk(self):
        pending = [self]
        while pending:
            node = pending.pop()
            if isinstance(node, Node):
                yield node
                pending.extend(reversed(node.children))

    def text(self, *, caption=False):
        parts, pending = [], [self]
        while pending:
            node = pending.pop()
            if isinstance(node, str):
                parts.append(node)
            elif node.tag not in {"script", "style", "button", "input", "select"}:
                if caption and node.tag == "a" and node.text().lower() in {
                    "download", "references", "extra data citation", "provenance"
                }:
                    continue
                pending.extend(reversed(node.children))
                if node.tag in {"br", "p", "li", "div"}:
                    parts.append(" ")
        return " ".join("".join(parts).split()).strip(" |")

    def inside(self, tags=(), ids=(), classes=()):
        node = self.parent
        while node:
            if (node.tag in tags or node.attrs.get("id") in ids
                    or set(node.attrs.get("class", "").split()).intersection(classes)):
                return node
            node = node.parent
        return None


class ReportParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.root = self.current = Node()
        self.nodes = 0

    def handle_starttag(self, tag, attrs):
        self.nodes += 1
        if self.nodes > 100_000 or self.current.depth > 128:
            raise ValueError("This report is too large to explore. Use Files to inspect its figures.")
        node = Node(tag, attrs, self.current)
        self.current.children.append(node)
        if tag not in {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}:
            self.current = node

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        self.handle_endtag(tag)

    def handle_endtag(self, tag):
        node = self.current
        while node.parent:
            if node.tag == tag:
                self.current = node.parent
                break
            node = node.parent

    def handle_data(self, data):
        self.current.children.append(data)


def local_path(report_path, href):
    """Normalize local report URLs without accepting absolute paths or schemes."""
    try:
        url = urlsplit(href or "")
    except ValueError:
        return None
    path = unquote(url.path)
    if url.scheme or url.netloc or not path or path.startswith("/") or "\\" in path or "\0" in path:
        return None
    relative = posixpath.normpath(posixpath.join(posixpath.dirname(report_path), path))
    if relative == ".." or relative.startswith("../"):
        return None
    return relative


def gallery(record, report_path=""):
    result = {"path": report_path, "title": record.get("title") or "Run figures",
              "description": [], "sections": [], "figures": [], "warnings": []}
    if not report_path:
        listing = outputs.list_files(record)
        for item in listing["files"]:
            if item["kind"] in {"image", "pdf"}:
                result["figures"].append({**item, "preview_path": item["path"], "caption": "",
                    "diagnostic": posixpath.dirname(item["path"]), "script": "", "tags": [], "links": [], "available": True})
        if listing.get("detail"):
            result["warnings"].append(listing["detail"])
        if listing.get("truncated"):
            result["warnings"].append("The output listing limit was reached; some figures may be omitted.")
        return result

    target = outputs.resolve_file(record, report_path)
    if outputs.kind_for(target) != "html":
        raise ValueError("Choose an HTML report")
    with target.open("rb") as handle:
        raw = handle.read(outputs.MAX_PREVIEW_BYTES + 1)
    if len(raw) > outputs.MAX_PREVIEW_BYTES:
        raise ValueError("This report exceeds the 25 MB limit. Use Files to inspect its figures.")
    parser = ReportParser()
    parser.feed(raw.decode("utf-8", errors="replace"))
    parser.close()
    section = None
    diagnostic = script = ""
    general = True
    seen = set()
    metadata_titles = {"authors", "maintainers", "projects", "references", "description", "summary"}
    for node in parser.root.walk():
        if node.inside(tags={"head", "script", "style", "nav"}, ids={"tabDiagnostics"}, classes={"dropdown"}):
            continue
        if node.attrs.get("id") in {"tabDiagnostics", "tabContentDiagnostics"}:
            general = False
        if node.tag == "h1":
            result["title"] = node.text() or result["title"]
        elif node.tag in {"h2", "h3", "h4"}:
            title = node.text()
            if general and title.lower() in metadata_titles:
                section = {"title": title, "items": []}
                result["sections"].append(section)
            else:
                general = False
                if node.tag == "h2":
                    diagnostic, script = title, ""
                else:
                    script = title
        elif general and node.tag in {"p", "li"} and not node.inside(tags={"figure", "li", "p"}):
            value = node.text()
            if value:
                if section is None:
                    result["description"].append(value)
                else:
                    links = []
                    for link in node.walk():
                        href = link.attrs.get("href", "")
                        if link.tag == "a" and href.startswith(("https://", "http://")):
                            links.append({"label": link.text() or href, "url": href})
                    section["items"].append({"text": value, "links": links})
        if node.tag not in {"img", "object", "embed"}:
            continue
        preview = local_path(report_path, node.attrs.get("src") or node.attrs.get("data"))
        if not preview or outputs.kind_for(Path(preview)) not in {"image", "pdf"}:
            continue
        general = False
        container = node.inside(tags={"figure"}) or node.inside(classes={"div_figure"}) or node.parent
        link = node.inside(tags={"a"})
        original = local_path(report_path, link.attrs.get("href")) if link else None
        path = original if original and outputs.kind_for(Path(original)) in {"image", "pdf"} else preview
        if path in seen:
            continue
        seen.add(path)
        caption = next((item.text(caption=True) for item in container.walk() if item.tag == "figcaption"), "")
        links = []
        for item in container.walk():
            relative = local_path(report_path, item.attrs.get("href")) if item.tag == "a" else None
            if relative and relative not in {path, preview}:
                try:
                    outputs.resolve_file(record, relative)
                    links.append({"label": item.text() or posixpath.basename(relative), "path": relative})
                except (ValueError, OSError):
                    pass
        wrapper = node.inside(classes={"div_figure"})
        tags = [part[2:].replace("_", " ") for part in (wrapper.attrs.get("class", "").split() if wrapper else []) if part.startswith("f_")]
        available = True
        try:
            outputs.resolve_file(record, preview)
        except (ValueError, OSError):
            available = False
        result["figures"].append({"path": path, "preview_path": preview, "name": posixpath.basename(path),
            "kind": outputs.kind_for(Path(path)), "caption": caption or node.attrs.get("alt", ""),
            "diagnostic": diagnostic, "script": script, "tags": tags, "links": links, "available": available})
        if len(result["figures"]) >= outputs.MAX_FILES:
            result["warnings"].append("The figure limit was reached; use Files to inspect remaining outputs.")
            break
    result["sections"] = [section for section in result["sections"] if section["items"]]
    return result
