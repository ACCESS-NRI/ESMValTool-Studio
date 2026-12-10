from __future__ import annotations

import importlib.util
import hashlib
import io
import json
import os
import re
import copy
import fnmatch
import fnmatch
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote

from ruamel.yaml import YAML
from ruamel.yaml.comments import CommentedMap
import yaml as pyyaml


MAX_RECIPE_BYTES = 2_000_000


def yaml_reader() -> YAML:
    parser = YAML(typ="rt")
    parser.preserve_quotes = True
    parser.allow_duplicate_keys = False
    parser.indent(mapping=2, sequence=4, offset=2)
    parser.width = 1000
    return parser


def parse_recipe(source: str):
    if len(source.encode("utf-8")) > MAX_RECIPE_BYTES:
        raise ValueError("Recipe exceeds the 2 MB editor limit")
    try:
        data = yaml_reader().load(source)
    except Exception as exc:
        if "found duplicate" not in str(exc):
            raise ValueError(str(exc)) from exc
        # Some upstream recipes repeat merge or ordinary keys. PyYAML accepts this
        # syntax; keep the original text intact for saving and submission.
        try:
            data = pyyaml.safe_load(source)
        except Exception as fallback_exc:
            raise ValueError(str(fallback_exc)) from fallback_exc
    if not isinstance(data, dict):
        raise ValueError("A recipe must be a YAML mapping")
    return data


def plain(value):
    if isinstance(value, dict):
        return {str(key): plain(item) for key, item in value.items()}
    if isinstance(value, list):
        return [plain(item) for item in value]
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


@lru_cache(maxsize=4)
def _reference_catalogue(root: Path | None) -> dict:
    if root is None:
        return {}
    path = root.parent / "config-references.yml"
    if not path.is_file():
        return {}
    try:
        return pyyaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except (OSError, pyyaml.YAMLError):
        return {}


def _people(values, catalogue: dict) -> list[dict]:
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, list):
        return []
    people = []
    for value in values:
        key = str(value)
        record = catalogue.get("authors", {}).get(key, {})
        people.append({"id": key, "name": record.get("name") or key.replace("_", " "),
                       "institute": record.get("institute") or "",
                       "orcid": record.get("orcid") if str(record.get("orcid", "")).startswith("https://orcid.org/") else ""})
    return people


def _references(values, root: Path | None) -> list[dict]:
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, list):
        return []
    output = []
    references_dir = (root.parent / "references").resolve() if root else None
    for value in values:
        key = str(value)
        title, url = key.replace("_", " "), ""
        path = (references_dir / f"{key}.bibtex").resolve() if references_dir and re.fullmatch(r"[A-Za-z0-9_-]+", key) else None
        if path and path.is_relative_to(references_dir) and path.is_file():
            bib = path.read_text(encoding="utf-8")
            match = re.search(r"(?im)^\s*title\s*=\s*([\{\"])(.+?)\s*[\}\"]\s*,?\s*$", bib)
            if match:
                title = re.sub(r"[{}]", "", match.group(2)).strip()
            doi = re.search(r"(?im)^\s*doi\s*=\s*[\{\"]([^}\"]+)", bib)
            link = re.search(r"(?im)^\s*url\s*=\s*[\{\"]([^}\"]+)", bib)
            if doi:
                url = "https://doi.org/" + doi.group(1)
            elif link and link.group(1).startswith("https://"):
                url = link.group(1)
        output.append({"id": key, "title": title, "url": url})
    return output


def summarize(source: str, metadata_root: Path | None = None) -> dict:
    recipe = parse_recipe(source)
    messages = []
    for key in ("documentation", "diagnostics"):
        if not isinstance(recipe.get(key), dict):
            messages.append(f"Missing or invalid '{key}' section")
    profiles = recipe.get("preprocessors") or {}
    diagnostics = recipe.get("diagnostics") or {}
    datasets = recipe.get("datasets") or []
    if not isinstance(profiles, dict):
        messages.append("'preprocessors' must be a mapping")
        profiles = {}
    if not isinstance(diagnostics, dict):
        diagnostics = {}
    if not isinstance(datasets, list):
        messages.append("'datasets' must be a list")
        datasets = []
    graph = {"datasets": [], "profiles": [], "variables": [], "diagnostics": []}
    dataset_groups = {}

    def add_dataset(dataset, scope: str, path: list) -> str:
        details = plain(dataset) if isinstance(dataset, dict) else {"value": plain(dataset)}
        occurrence = {"path": path, "scope": scope,
                      "summary": " · ".join(str(details[key]) for key in ("exp", "ensemble", "mip") if details.get(key))}
        if isinstance(dataset, dict) and dataset.get("dataset"):
            group_key = ("model", str(dataset.get("project", "")), str(dataset["dataset"]))
        else:
            group_key = ("definition", json.dumps(details, sort_keys=True, default=str))
        if group_key in dataset_groups:
            item = graph["datasets"][dataset_groups[group_key]]
            item["definition_count"] += 1
            item["occurrences"].append(occurrence)
            if scope not in item["scopes"] and len(item["scopes"]) < 5:
                item["scopes"].append(scope)
            return item["id"]
        index = len(graph["datasets"])
        dataset_groups[group_key] = index
        graph["datasets"].append({
            "id": f"dataset-{index}",
            "label": str(dataset.get("dataset", f"Dataset {index + 1}")) if isinstance(dataset, dict) else str(dataset),
            "detail": str(dataset.get("project", "")) if isinstance(dataset, dict) else "",
            "scope": scope, "scopes": [scope], "settings": details, "definition_count": 1,
            "occurrences": [occurrence],
        })
        return f"dataset-{index}"

    global_dataset_ids = [add_dataset(dataset, "Recipe", ["datasets", index])
                          for index, dataset in enumerate(datasets)]
    for name, steps in profiles.items():
        if not isinstance(steps, dict):
            messages.append(f"Preprocessor '{name}' must be a mapping")
            continue
        graph["profiles"].append({
            "id": str(name), "label": str(name),
            "steps": [{"name": str(step), "parameters": plain(value)} for step, value in steps.items() if step != "custom_order"],
            "custom_order": bool(steps.get("custom_order", False)),
        })
    for name, diagnostic in diagnostics.items():
        if not isinstance(diagnostic, dict):
            messages.append(f"Diagnostic '{name}' must be a mapping")
            continue
        variables = diagnostic.get("variables") or {}
        scripts = diagnostic.get("scripts") or {}
        if not isinstance(scripts, dict):
            messages.append(f"Diagnostic '{name}' scripts must be a mapping")
            scripts = {}
        diagnostic_datasets = diagnostic.get("additional_datasets") or []
        if not isinstance(diagnostic_datasets, list):
            messages.append(f"Diagnostic '{name}' additional_datasets must be a list")
            diagnostic_datasets = []
        diagnostic_dataset_ids = [add_dataset(dataset, f"Diagnostic {name}",
                                              ["diagnostics", str(name), "additional_datasets", index])
                                  for index, dataset in enumerate(diagnostic_datasets)]
        variable_items = []
        if isinstance(variables, dict):
            for var_name, variable in variables.items():
                profile = variable.get("preprocessor") if isinstance(variable, dict) else None
                short_name = variable.get("short_name") if isinstance(variable, dict) else None
                variable_label = str(short_name or var_name)
                variable_datasets = (variable.get("additional_datasets") or []) if isinstance(variable, dict) else []
                if not isinstance(variable_datasets, list):
                    messages.append(f"{name}/{var_name} additional_datasets must be a list")
                    variable_datasets = []
                variable_dataset_ids = [add_dataset(dataset, f"Variable {name}/{var_name}",
                                                    ["diagnostics", str(name), "variables", str(var_name),
                                                     "additional_datasets", index])
                                        for index, dataset in enumerate(variable_datasets)]
                dataset_ids = list(dict.fromkeys(global_dataset_ids + diagnostic_dataset_ids + variable_dataset_ids))
                if profile and profile != "default" and profile not in profiles:
                    messages.append(f"{name}/{var_name} refers to missing preprocessor '{profile}'")
                variable_items.append({
                    "name": str(var_name), "short_name": variable_label,
                    "profile": str(profile or "default"),
                })
                graph["variables"].append({
                    "id": f"{name}/{var_name}", "name": str(var_name),
                    "short_name": variable_label, "diagnostic": str(name),
                    "profile": str(profile or "default"),
                    "dataset_ids": dataset_ids,
                    "detail": plain(variable) if isinstance(variable, dict) else {},
                })
        else:
            messages.append(f"Diagnostic '{name}' variables must be a mapping")
        script_items = []
        for script_name, script in scripts.items():
            path = script.get("script") if isinstance(script, dict) else ""
            if not isinstance(path, str) or not path.strip():
                messages.append(f"{name}/{script_name} has no script path")
            script_items.append({"name": str(script_name), "path": str(path or "")})
        ancestors = diagnostic.get("ancestors", [])
        if not isinstance(ancestors, list):
            messages.append(f"Diagnostic '{name}' ancestors must be a list")
            ancestors = []
        # Exact diagnostic/script references can be checked here. ESMValTool also
        # accepts variable names and wildcard patterns, which need runtime validation.
        for ancestor in ancestors:
            if isinstance(ancestor, str) and "/" in ancestor and not any(c in ancestor for c in "*?[]"):
                ancestor_diagnostic, ancestor_script = ancestor.split("/", 1)
                candidate = diagnostics.get(ancestor_diagnostic)
                candidate_scripts = candidate.get("scripts") if isinstance(candidate, dict) else None
                if not isinstance(candidate_scripts, dict) or ancestor_script not in candidate_scripts:
                    messages.append(f"{name} refers to missing ancestor '{ancestor}'")
        graph["diagnostics"].append({
            "id": str(name), "label": str(name),
            "variables": variable_items, "scripts": script_items,
            "ancestors": [str(x) for x in ancestors],
        })
    documentation = recipe.get("documentation") or {}
    documentation = documentation if isinstance(documentation, dict) else {}
    metadata_root = metadata_root or available_recipe_root()
    catalogue = _reference_catalogue(metadata_root)
    from .catalogue import get_catalogue
    from .recipe_model import build_model
    model = build_model(recipe, editable=isinstance(recipe, CommentedMap), order=get_catalogue()['order'])
    messages.extend(item['message'] for item in model['issues'] if item['severity'] == 'error' and item['message'] not in messages)
    return {
        "title": str(documentation.get("title", "Untitled recipe")),
        "description": str(documentation.get("description", "")),
        "documentation": {
            "authors": _people(documentation.get("authors"), catalogue),
            "maintainers": _people(documentation.get("maintainer"), catalogue),
            "references": _references(documentation.get("references"), metadata_root),
            "projects": [{"id": str(key), "name": catalogue.get("projects", {}).get(str(key), str(key))}
                         for key in (documentation.get("projects") or [])] if isinstance(documentation.get("projects"), list) else [],
        },
        "graph": graph, "model": model, "messages": messages,
        "counts": {key: len(graph[key]) for key in graph},
    }


def available_recipe_root() -> Path | None:
    configured = os.environ.get("ESMVAL_GUI_RECIPE_ROOT")
    candidates = []
    if configured:
        candidates.append(Path(configured).expanduser())
    try:
        spec = importlib.util.find_spec("esmvaltool")
        if spec and spec.submodule_search_locations:
            candidates.append(Path(next(iter(spec.submodule_search_locations))) / "recipes")
    except (ImportError, ValueError):
        pass
    candidates.append(Path(__file__).resolve().parents[2] / "ESMValTool" / "ESMValTool" / "esmvaltool" / "recipes")
    for candidate in candidates:
        if candidate.is_dir():
            return candidate.resolve()
    return None


@lru_cache(maxsize=512)
def _library_metadata(path: Path, mtime_ns: int, size: int) -> dict:
    """Index the title and declared data facets from one bounded recipe read."""
    empty = {key: [] for key in ("realms", "projects", "datasets", "variables")}
    fallback_title = path.stem.removeprefix("recipe_").replace("_", " ")
    fallback = {**empty, "title": fallback_title, "description": "", "content_sha256": None}
    if size > MAX_RECIPE_BYTES:
        return fallback
    try:
        source = path.read_bytes()
        fallback["content_sha256"] = hashlib.sha256(source).hexdigest()
        recipe = pyyaml.safe_load(source.decode("utf-8"))
    except (OSError, UnicodeError, pyyaml.YAMLError):
        return fallback
    if not isinstance(recipe, dict):
        return fallback
    documentation = recipe.get("documentation")
    title = documentation.get("title") if isinstance(documentation, dict) else None
    title = " ".join(title.split()) if isinstance(title, str) and title.strip() else fallback_title
    description = documentation.get("description", "") if isinstance(documentation, dict) else ""
    description = " ".join(description.split())[:600] if isinstance(description, str) else ""
    diagnostics = recipe.get("diagnostics") if isinstance(recipe, dict) else None
    diagnostics = diagnostics if isinstance(diagnostics, dict) else {}
    facets = {key: set() for key in empty}

    def add_project(value):
        if isinstance(value, str) and value.strip():
            facets["projects"].add(value.strip())

    def add_datasets(values):
        if not isinstance(values, list):
            return
        for value in values:
            if isinstance(value, dict):
                name = value.get("dataset")
                add_project(value.get("project"))
            else:
                name = value
            if isinstance(name, str) and name.strip():
                facets["datasets"].add(name.strip())

    add_project(recipe.get("project"))
    add_datasets(recipe.get("datasets"))
    for diagnostic in diagnostics.values():
        if not isinstance(diagnostic, dict):
            continue
        add_project(diagnostic.get("project"))
        add_datasets(diagnostic.get("additional_datasets"))
        values = diagnostic.get("realms") or []
        if isinstance(values, str):
            values = [values]
        if isinstance(values, list):
            facets["realms"].update(value.strip() for value in values if isinstance(value, str) and value.strip())
        variables = diagnostic.get("variables")
        if not isinstance(variables, dict):
            continue
        for key, variable in variables.items():
            if isinstance(variable, dict):
                add_project(variable.get("project"))
                add_datasets(variable.get("additional_datasets"))
                name = variable.get("short_name") or key
            else:
                name = key
            if isinstance(name, str) and name.strip():
                facets["variables"].add(name.strip())
    return {"title": title, "description": description, "content_sha256": fallback["content_sha256"],
            **{key: sorted(values, key=str.casefold) for key, values in facets.items()}}


def list_recipes(root: Path, query: str = "", *, include_gallery: bool = False) -> list[dict]:
    terms = query.casefold().split()
    items = []
    for path in sorted(root.rglob("recipe_*.yml")):
        relative = path.relative_to(root).as_posix()
        stat = path.stat()
        metadata = _library_metadata(path, stat.st_mtime_ns, stat.st_size)
        if terms:
            searchable = " ".join([metadata["title"], relative, *metadata["variables"]]).casefold()
            if not all(term in searchable for term in terms):
                continue
        item = {"path": relative, "name": path.name,
                "group": path.parent.relative_to(root).as_posix(), **metadata}
        if include_gallery:
            try:
                item["figure"] = library_recipe_info(root, relative)["figure"]
            except (OSError, ValueError):
                item["figure"] = None
        items.append(item)
    return items


def read_library_recipe(root: Path, relative: str) -> str:
    root = root.resolve()
    target = (root / relative).resolve()
    if not target.is_relative_to(root) or not target.is_file() or target.suffix not in (".yml", ".yaml"):
        raise FileNotFoundError("Recipe not found in library")
    if target.stat().st_size > MAX_RECIPE_BYTES:
        raise ValueError("Recipe exceeds the 2 MB editor limit")
    return target.read_text(encoding="utf-8")


def documentation_root(root: Path) -> Path | None:
    configured = os.environ.get("ESMVAL_GUI_DOCS_ROOT")
    candidates = [Path(configured).expanduser()] if configured else []
    candidates.append(root.parent.parent / "doc" / "sphinx" / "source")
    return next((path.resolve() for path in candidates if path.is_dir()), None)


@lru_cache(maxsize=4)
def _documentation_pages(docs_root: Path) -> list[tuple[Path, str]]:
    pages = []
    for path in sorted((docs_root / "recipes").rglob("*.rst")):
        if path.name in {"index.rst", "legacy_recipe_list.rst", "broken_recipe_list.rst"}:
            continue
        try:
            pages.append((path, path.read_text(encoding="utf-8")))
        except OSError:
            continue
    return pages


def _figures_from_page(docs_root: Path, page: Path, content: str, recipe_name: str) -> list[dict]:
    figures = []
    for match in re.finditer(r"(?m)^\.\. (?:figure|image)::\s+(\S+)", content):
        asset = match.group(1)
        if not asset.startswith("/recipes/figures/"):
            continue
        target = (docs_root / asset.lstrip("/")).resolve()
        if not target.is_relative_to(docs_root / "recipes" / "figures") or not target.is_file():
            continue
        if target.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp", ".svg"}:
            continue
        next_directive = re.search(r"(?m)^\.\. ", content[match.end():])
        block = content[match.end():match.end() + next_directive.start()] if next_directive else content[match.end():]
        caption_lines = []
        started = False
        for line in block.splitlines():
            stripped = line.strip()
            if not stripped:
                if started:
                    break
                continue
            if stripped.startswith(":") or stripped.startswith(".."):
                continue
            started = True
            caption_lines.append(stripped)
        caption = " ".join(caption_lines)
        # A caption's figure number is an explicit link for diagnostics named
        # Figure_1, Figure_3a, etc. Do not use a bare digit from an image filename.
        number = re.match(r"(?i)^fig(?:ure)?\.?\s+(\d+[a-z]?(?:\.\d+)*)(?=\s|:|\.(?:\s|$)|$)", caption)
        matched = recipe_name in (asset + " " + block).lower()
        figures.append({"url": "/api/docs-figure/" + target.relative_to(docs_root).as_posix(),
                        "caption": caption, "figure_id": number.group(1).lower() if number else None,
                        "scope": "recipe" if page.stem.lower() == Path(recipe_name).stem or matched else "documentation",
                        "match": matched})
    return figures


def _figure_from_page(docs_root: Path, page: Path, content: str, recipe_name: str) -> dict | None:
    figures = _figures_from_page(docs_root, page, content, recipe_name)
    if not figures:
        return None
    examples = {
        "recipe_python.yml": "timeseries.png", "recipe_easy_ipcc.yml": "IPCC_AR6_figure_9.3a_1850-2100.png",
        "recipe_extract_shape.yml": "elbe.png", "recipe_decadal.yml": "decadal_first_example.png",
    }
    preferred = examples.get(recipe_name)
    figure = next((item for item in figures if Path(item["url"]).name == preferred), None)
    figure = figure or next((item for item in figures if item["match"]), figures[0])
    return {"url": figure["url"], "caption": figure["caption"],
            "scope": "recipe" if page.stem == Path(recipe_name).stem or preferred else "documentation"}


def _overview_from_page(content: str, recipe_name: str, exact: bool) -> str:
    heading = re.search(r"(?im)^Overview\s*\n[-=]{3,}\s*\n", content)
    if heading is None:
        return ""
    remainder = content[heading.end():]
    next_heading = re.search(r"(?m)^[^\n]+\n[-=]{3,}\s*\n", remainder)
    section = remainder[:next_heading.start()] if next_heading else remainder
    paragraphs = [re.sub(r"\s+", " ", paragraph).strip()
                  for paragraph in re.split(r"\n\s*\n", section)
                  if paragraph.strip() and not paragraph.lstrip().startswith(("*", "..", "#", ":"))]
    if not paragraphs:
        return ""
    paragraph = paragraphs[0]
    if not exact:
        paragraph = next((item for item in paragraphs if recipe_name.lower() in item.lower()), paragraph)
    paragraph = re.sub(r"`([^`<>]+)\s*<https?://[^>]+>`__?", r"\1", paragraph)
    paragraph = re.sub(r"``([^`]+)``", r"\1", paragraph)
    paragraph = re.sub(r"\[([^]]+)\]\(https?://[^)]+\)", r"\1", paragraph)
    return re.sub(r"\s+", " ", paragraph).strip()


def library_recipe_info(root: Path, relative: str) -> dict:
    # Validate the source path before using it in links or documentation lookup.
    read_library_recipe(root, relative)
    return _recipe_documentation(documentation_root(root), relative).copy()


@lru_cache(maxsize=512)
def _recipe_documentation(docs_root: Path | None, relative: str) -> dict:
    name = Path(relative).name.lower()
    info = {"source_path": "esmvaltool/recipes/" + relative,
            "source_url": "https://github.com/ESMValGroup/ESMValTool/blob/main/esmvaltool/recipes/" + "/".join(quote(part, safe="") for part in Path(relative).parts),
            "docs_url": "", "overview": "", "figure": None, "figures": []}
    if docs_root is None:
        return info
    pages = _documentation_pages(docs_root)
    exact = next(((path, content) for path, content in pages if path.stem == Path(relative).stem), None)
    canonical_name = re.sub(r"[^a-z0-9]", "", name)
    page = exact or next(((path, content) for path, content in pages
                          if re.search(r"(?<![\w.-])" + re.escape(name) + r"(?![\w.-])", content.lower())), None)
    page = page or next(((path, content) for path, content in pages
                         if canonical_name in re.sub(r"[^a-z0-9]", "", content.lower())), None)
    if page is None:
        return info
    path, content = page
    info["docs_url"] = "https://docs.esmvaltool.org/en/latest/" + path.relative_to(docs_root).with_suffix(".html").as_posix()
    info["overview"] = _overview_from_page(content, name, exact is not None)
    info["figure"] = _figure_from_page(docs_root, path, content, name)
    info["figures"] = [{key: value for key, value in figure.items() if key != "match"}
                       for figure in _figures_from_page(docs_root, path, content, name)]
    associations = json.loads((Path(__file__).parent / 'data' / 'diagnostic_examples.json').read_text())
    for figure in info['figures']:
        association = associations.get(name, {}).get(figure['url'].removeprefix('/api/docs-figure/'))
        if association:
            figure['documentation_caption'] = figure['caption']
            figure.update(association)
    return info


def edit_profile(source: str, name: str, step: str, parameters: str | None, remove: bool = False) -> str:
    parser, recipe = _editable(source)
    profiles = recipe.get("preprocessors")
    if not isinstance(profiles, dict) or name not in profiles or not isinstance(profiles[name], dict):
        raise ValueError("Preprocessor profile not found")
    _detach_anchored_containers(recipe, ['preprocessors', name, step])
    profiles = recipe['preprocessors']
    if remove:
        profiles[name].pop(step, None)
    else:
        if not step or any(ch in step for ch in "\r\n"):
            raise ValueError("Enter a valid step name")
        if not parameters or not parameters.strip():
            value = {}
        else:
            try:
                value = parser.load(parameters)
            except Exception as exc:
                raise ValueError(f"Invalid step parameters: {exc}") from exc
        profiles[name][step] = value
    return _dump_edit(parser, recipe, source)


def _editable(source: str):
    parser = yaml_reader()
    try:
        recipe = parser.load(source)
    except Exception as exc:
        raise ValueError("This recipe uses duplicate YAML keys. Edit its YAML directly to preserve them.") from exc
    if not isinstance(recipe, dict):
        raise ValueError("A recipe must be a YAML mapping")
    return parser, recipe


def _dump_edit(parser: YAML, recipe: dict, source: str) -> str:
    stream = io.StringIO()
    parser.dump(recipe, stream)
    output = stream.getvalue()
    first_key = re.search(r"(?m)^[A-Za-z_][A-Za-z0-9_-]*:\s*", source)
    if first_key:
        header = source[:first_key.start()]
        if header and not output.startswith(header):
            output = header + output
    return output


def _node_parent(recipe: dict, kind: str, path: list):
    dataset_path = (len(path) == 2 and path[0] == "datasets" and type(path[1]) is int) or (
        len(path) == 4 and path[0] == "diagnostics" and isinstance(path[1], str)
        and path[2] == "additional_datasets" and type(path[3]) is int) or (
        len(path) == 6 and path[0] == "diagnostics" and isinstance(path[1], str)
        and path[2] == "variables" and isinstance(path[3], str)
        and path[4] == "additional_datasets" and type(path[5]) is int)
    valid = (
        kind == "dataset" and dataset_path
        or kind == "variable" and len(path) == 4 and path[0] == "diagnostics"
        and isinstance(path[1], str) and path[2] == "variables" and isinstance(path[3], str)
        or kind == "diagnostic" and len(path) == 2 and path[0] == "diagnostics"
        and isinstance(path[1], str)
        or kind == "profile" and len(path) == 2 and path[0] == "preprocessors"
        and isinstance(path[1], str)
        or kind == "script" and len(path) == 4 and path[0] == "diagnostics"
        and isinstance(path[1], str) and path[2] == "scripts" and isinstance(path[3], str)
    )
    if not valid:
        raise ValueError("Invalid recipe node path")
    current = recipe
    for part in path[:-1]:
        if isinstance(current, dict) and isinstance(part, str) and part in current:
            current = current[part]
        elif isinstance(current, list) and type(part) is int and 0 <= part < len(current):
            current = current[part]
        else:
            raise ValueError("Recipe node no longer exists")
    key = path[-1]
    if isinstance(current, dict) and isinstance(key, str) and key in current:
        return current, key
    if isinstance(current, list) and type(key) is int and 0 <= key < len(current):
        return current, key
    raise ValueError("Recipe node no longer exists")


def read_node(source: str, kind: str, path: list) -> dict:
    parser, recipe = _editable(source)
    parent, key = _node_parent(recipe, kind, path)
    stream = io.StringIO()
    parser.dump(parent[key], stream)
    shared = []
    def visit(value, current, ancestors):
        if value is parent[key]:
            shared.append(current)
        if not isinstance(value, (dict, list)) or id(value) in ancestors:
            return
        for part, child in (value.items() if isinstance(value, dict) else enumerate(value)):
            visit(child, [*current, part], ancestors | {id(value)})
    visit(recipe, [], set())
    return {"definition": stream.getvalue(), "name": str(key) if kind != "dataset" else "",
            "settings": plain(parent[key]), "shared_paths": shared}


def _profile_reference_paths(recipe):
    paths = []
    def datasets(values, path):
        for index, value in enumerate(values or []):
            if isinstance(value, dict) and 'preprocessor' in value:
                paths.append([*path, index, 'preprocessor'])
    datasets(recipe.get('datasets'), ['datasets'])
    for name, diagnostic in (recipe.get('diagnostics') or {}).items():
        if not isinstance(diagnostic, dict):
            continue
        dp = ['diagnostics', name]
        datasets(diagnostic.get('additional_datasets'), [*dp, 'additional_datasets'])
        for group, variable in (diagnostic.get('variables') or {}).items():
            if not isinstance(variable, dict):
                continue
            vp = [*dp, 'variables', group]
            if 'preprocessor' in variable:
                paths.append([*vp, 'preprocessor'])
            datasets(variable.get('additional_datasets'), [*vp, 'additional_datasets'])
    return paths


def _value_at(recipe, path):
    for part in path:
        recipe = recipe[part]
    return recipe


def _replace_profile_references(recipe, old, new):
    for path in _profile_reference_paths(recipe):
        if _value_at(recipe, path) != old:
            continue
        _detach_anchored_containers(recipe, path)
        target = _value_at(recipe, path[:-1])
        if new is None and not any('preprocessor' in merged for merged in getattr(target, 'merge', [])):
            del target['preprocessor']
        else:
            target['preprocessor'] = new or 'default'


def _rewrite_task_references(recipe, before_tasks, replacements, renamed_diagnostic=None):
    """Update explicit task references; refuse ambiguous wildcard rewrites."""
    from .recipe_model import task_ids
    after_tasks = task_ids(recipe)
    for diagnostic_name, diagnostic in (recipe.get('diagnostics') or {}).items():
        if not isinstance(diagnostic, dict):
            continue
        old_diagnostic = (renamed_diagnostic[0] if renamed_diagnostic and diagnostic_name == renamed_diagnostic[1]
                          else diagnostic_name)
        containers = [(['diagnostics', diagnostic_name], diagnostic)]
        containers += [(['diagnostics', diagnostic_name, 'scripts', name], settings)
                       for name, settings in (diagnostic.get('scripts') or {}).items()]
        for path, settings in containers:
            if not isinstance(settings, dict) or not isinstance(settings.get('ancestors'), list):
                continue
            updated = []
            for ancestor in settings['ancestors']:
                if not isinstance(ancestor, str):
                    updated.append(ancestor)
                    continue
                if len(path) == 2 and renamed_diagnostic and ancestor == renamed_diagnostic[0]:
                    updated.append(renamed_diagnostic[1])
                    continue
                if len(path) == 2 and ancestor in replacements:
                    if replacements[ancestor] is not None:
                        updated.append(replacements[ancestor])
                    continue
                absolute = ancestor if '/' in ancestor else f'{old_diagnostic}/{ancestor}'
                if any(c in ancestor for c in '*?['):
                    candidate = ancestor
                    if renamed_diagnostic and ancestor.startswith(renamed_diagnostic[0] + '/'):
                        candidate = renamed_diagnostic[1] + ancestor[len(renamed_diagnostic[0]):]
                    normalized = candidate if '/' in candidate else f'{diagnostic_name}/{candidate}'
                    expected = {replacements.get(task, task) for task in fnmatch.filter(sorted(before_tasks), absolute)} - {None}
                    actual = set(fnmatch.filter(sorted(after_tasks), normalized))
                    if expected != actual:
                        raise ValueError(f"Ancestor pattern {ancestor!r} would change meaning. Replace it with explicit task names before this edit.")
                    if actual or not fnmatch.filter(sorted(before_tasks), absolute):
                        updated.append(candidate)
                    continue
                target = replacements.get(absolute, absolute)
                if target is None:
                    continue
                if '/' not in ancestor and target.startswith(str(diagnostic_name) + '/'):
                    target = target.split('/', 1)[1]
                updated.append(target)
            if updated != settings['ancestors']:
                _detach_anchored_containers(recipe, [*path, 'ancestors'])
                _value_at(recipe, path)['ancestors'] = updated


def delete_node(source: str, kind: str, path: list, all_occurrences: bool = False) -> str:
    parser, recipe = _editable(source)
    from .recipe_model import task_ids
    before_tasks = task_ids(recipe)
    _node_parent(recipe, kind, path)
    paths = [path]
    if all_occurrences:
        if kind != "dataset":
            raise ValueError("Only datasets have multiple definitions")
        group = next(item for item in summarize(source)["graph"]["datasets"]
                     if any(occurrence["path"] == path for occurrence in item["occurrences"]))
        # Remove higher list indexes first, so the remaining paths stay valid.
        paths = sorted((item["path"] for item in group["occurrences"]),
                       key=lambda item: item[-1], reverse=True)
    for target in paths:
        _detach_anchored_containers(recipe, target)
        parent, key = _node_parent(recipe, kind, target)
        del parent[key]

    if kind == 'profile':
        _replace_profile_references(recipe, path[-1], None)
    if kind in {'diagnostic', 'script', 'variable'}:
        replacements = {task: None for task in before_tasks - task_ids(recipe)}
        if kind == 'diagnostic':
            replacements[path[1]] = None
        _rewrite_task_references(recipe, before_tasks, replacements)
    return _dump_edit(parser, recipe, source)


def _detach_anchored_containers(recipe: dict, path: list) -> None:
    current = recipe
    for part in path[:-1]:
        child = current[part]
        if getattr(getattr(child, "anchor", None), "value", None):
            child = copy.deepcopy(child)
            child.yaml_set_anchor(None)
            current[part] = child
        current = child


def edit_node(source: str, kind: str, path: list, definition: str, name: str | None = None) -> tuple[str, list]:
    parser, recipe = _editable(source)
    from .recipe_model import task_ids
    before_tasks = task_ids(recipe)
    parent, key = _node_parent(recipe, kind, path)
    try:
        replacement = parser.load(definition)
    except Exception as exc:
        raise ValueError(f"Invalid definition YAML: {exc}") from exc
    if not isinstance(replacement, dict):
        raise ValueError("The definition must be a YAML mapping")
    _detach_anchored_containers(recipe, path)
    parent, key = _node_parent(recipe, kind, path)
    new_key = key
    if kind != "dataset" and name is not None and name != key:
        if not name.strip() or name != name.strip() or any(ch in name for ch in "\r\n"):
            raise ValueError("Enter a valid name")
        if kind == "profile" and not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", name):
            raise ValueError("Use letters, numbers, underscores or hyphens for the profile name")
        if name in parent:
            raise ValueError("That name is already in use")
        new_key = name
    if new_key == key:
        parent[key] = replacement
    else:
        if kind == 'variable' and 'short_name' not in replacement:
            # Renaming the YAML group must not change its implicit climate variable.
            replacement['short_name'] = str(key)
        parent.insert(list(parent).index(key), new_key, replacement)
        del parent[key]
        if kind == 'profile':
            _replace_profile_references(recipe, key, new_key)
        if kind in {'diagnostic', 'variable', 'script'}:
            replacements = ({task: str(new_key) + task[len(key):] for task in before_tasks if task.startswith(str(key) + '/')}
                            if kind == 'diagnostic' else {f'{path[1]}/{key}': f'{path[1]}/{new_key}'})
            _rewrite_task_references(recipe, before_tasks, replacements,
                                     (key, new_key) if kind == 'diagnostic' else None)
    updated_path = [*path[:-1], new_key]
    return _dump_edit(parser, recipe, source), updated_path


def edit_node_fields(source: str, kind: str, path: list, fields: dict[str, str],
                     removed: list[str], name: str | None = None) -> tuple[str, list]:
    parser, recipe = _editable(source)
    parent, key = _node_parent(recipe, kind, path)
    if not isinstance(parent[key], dict):
        raise ValueError("This definition is not a YAML mapping; use the YAML editor")
    replacement = copy.deepcopy(parent[key])
    for field in removed:
        replacement.pop(field, None)
    for field, raw in fields.items():
        if not field or any(ch in field for ch in "\r\n"):
            raise ValueError("Enter a valid setting name")
        if kind == 'script' and field == 'ancestors':
            try:
                value = parser.load(raw)
            except Exception as exc:
                raise ValueError(f'Invalid input tasks: {exc}') from exc
            if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
                raise ValueError('Input tasks must be a list of task names or patterns')
            replacement[field] = value
            continue
        if field in replacement and isinstance(replacement[field], (dict, list)):
            raise ValueError(f"Edit nested setting '{field}' in the YAML definition")
        if isinstance(replacement.get(field), str):
            value = raw
        else:
            try:
                value = parser.load(raw if raw.strip() else "''")
            except Exception as exc:
                raise ValueError(f"Invalid value for {field}: {exc}") from exc
        if isinstance(value, (dict, list)):
            raise ValueError(f"Setting '{field}' must be a scalar value")
        replacement[field] = value
    stream = io.StringIO()
    parser.dump(replacement, stream)
    return edit_node(source, kind, path, stream.getvalue(), name)


def create_profile(source: str, name: str) -> str:
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", name):
        raise ValueError("Use letters, numbers, underscores or hyphens for the profile name")
    parser, recipe = _editable(source)
    profiles = recipe.get("preprocessors")
    if profiles is None:
        profiles = CommentedMap()
        recipe.insert(1 if "documentation" in recipe else 0, "preprocessors", profiles)
    if not isinstance(profiles, dict):
        raise ValueError("'preprocessors' must be a mapping")
    if name in profiles:
        raise ValueError("This preprocessor profile name is already in use")
    profiles[name] = CommentedMap()
    return _dump_edit(parser, recipe, source)


def build_recipe(*, title: str, description: str, author: str, filename: str, dataset: str, project: str,
                 exp: str = "", ensemble: str = "", grid: str = "", diagnostic: str,
                 variable: str, short_name: str = "", mip: str = "Amon", realm: str = "",
                 script_name: str = "", script_path: str = "", version: str = "",
                 frequency: str = "", timerange: str = "") -> str:
    """Create a small, editable recipe without borrowing from an existing recipe."""
    title, description, author, filename = title.strip(), description.strip(), author.strip(), filename.strip()
    dataset, project, exp = dataset.strip(), project.strip(), exp.strip()
    ensemble, grid = ensemble.strip(), grid.strip()
    version, frequency, timerange = version.strip(), frequency.strip(), timerange.strip()
    diagnostic, variable, short_name = diagnostic.strip(), variable.strip(), short_name.strip()
    mip, realm, script_name, script_path = mip.strip(), realm.strip(), script_name.strip(), script_path.strip()
    if not title or len(title) > 160 or not description or not author or any(char in author for char in "\r\n"):
        raise ValueError("Enter a title, description and author for the recipe")
    if not re.fullmatch(r"recipe_[A-Za-z0-9_-]+\.ya?ml", filename):
        raise ValueError("Use a filename like recipe_my_analysis.yml")
    if not dataset or len(dataset) > 120 or not project:
        raise ValueError("Enter a dataset name and project")
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", diagnostic):
        raise ValueError("Use letters, numbers, underscores or hyphens for the diagnostic name")
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", variable):
        raise ValueError("Use letters, numbers, underscores or hyphens for the variable group")
    if short_name and not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", short_name):
        raise ValueError("Enter a valid climate variable short name")
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", mip):
        raise ValueError("Enter a valid MIP table, such as Amon")
    if realm and realm not in {"atmos", "atmosChem", "land", "ocean", "ocnBgchem", "seaIce"}:
        raise ValueError("Choose a supported realm")
    if script_path and not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", script_name or "plot"):
        raise ValueError("Enter a valid script name")
    for value in (dataset, project, exp, ensemble, grid, script_path, version, frequency, timerange):
        if any(character in value for character in "\r\n"):
            raise ValueError("Dataset and script settings must be single-line values")

    recipe = CommentedMap()
    recipe["documentation"] = CommentedMap({"title": title, "description": description, "authors": [author]})
    entry = CommentedMap({"dataset": dataset, "project": project})
    for key, value in (("exp", exp), ("ensemble", ensemble), ("grid", grid),
                       ("version", version), ("frequency", frequency), ("timerange", timerange)):
        if value:
            entry[key] = value
    recipe["datasets"] = [entry]
    recipe["preprocessors"] = CommentedMap()
    variable_entry = CommentedMap()
    if short_name and short_name != variable:
        variable_entry["short_name"] = short_name
    variable_entry["mip"] = mip
    diagnostic_entry = CommentedMap({"description": description})
    if realm:
        diagnostic_entry["realms"] = [realm]
    diagnostic_entry["variables"] = CommentedMap({variable: variable_entry})
    scripts = CommentedMap()
    if script_path:
        scripts[script_name or "plot"] = CommentedMap({"script": script_path})
    diagnostic_entry["scripts"] = scripts
    recipe["diagnostics"] = CommentedMap({diagnostic: diagnostic_entry})
    stream = io.StringIO()
    yaml_reader().dump(recipe, stream)
    return stream.getvalue()


def add_script(source: str, diagnostic: str, name: str, path: str) -> str:
    """Add a diagnostic script while preserving the surrounding recipe YAML."""
    diagnostic, name, path = diagnostic.strip(), name.strip(), path.strip()
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", name):
        raise ValueError("Use letters, numbers, underscores or hyphens for the script name")
    if not path or any(character in path for character in "\r\n"):
        raise ValueError("Enter a single-line script path")
    parser, recipe = _editable(source)
    diagnostics = recipe.get("diagnostics")
    target = diagnostics.get(diagnostic) if isinstance(diagnostics, dict) else None
    if not isinstance(target, dict):
        raise ValueError("Select an existing diagnostic")
    scripts = target.get("scripts")
    if scripts is None:
        scripts = CommentedMap()
        target["scripts"] = scripts
    if not isinstance(scripts, dict):
        raise ValueError("This diagnostic's scripts must be a mapping")
    if name in scripts:
        raise ValueError("This script name is already in use in the diagnostic")
    scripts[name] = CommentedMap({"script": path})
    return _dump_edit(parser, recipe, source)


def create_node(source: str, kind: str, name: str, *, diagnostic: str = "", variable: str = "",
                scope: str = "recipe", project: str = "", exp: str = "", ensemble: str = "",
                grid: str = "", mip: str = "", short_name: str = "",
                profile: str = "default", script_name: str = "", script_path: str = "") -> tuple[str, list]:
    name = name.strip()
    if kind not in {"dataset", "profile", "variable", "diagnostic"}:
        raise ValueError("Choose a valid recipe component")
    if kind == "dataset":
        if not name or len(name) > 120 or any(ch in name for ch in "\r\n"):
            raise ValueError("Enter a dataset name")
    elif not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", name):
        raise ValueError("Use a name starting with a letter, followed by letters, numbers, underscores or hyphens")
    if kind == "profile":
        return create_profile(source, name), ["preprocessors", name]

    parser, recipe = _editable(source)
    diagnostics = recipe.get("diagnostics")
    if kind in {"diagnostic", "variable"}:
        if diagnostics is None:
            diagnostics = CommentedMap()
            recipe["diagnostics"] = diagnostics
        if not isinstance(diagnostics, dict):
            raise ValueError("'diagnostics' must be a mapping")

    if kind == "diagnostic":
        if name in diagnostics:
            raise ValueError("This diagnostic name is already in use")
        if bool(script_name.strip()) != bool(script_path.strip()):
            raise ValueError("Enter both a script name and path, or leave both blank")
        entry = CommentedMap()
        entry["variables"] = CommentedMap()
        entry["scripts"] = CommentedMap()
        if script_name.strip():
            if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", script_name.strip()):
                raise ValueError("Enter a valid script name")
            if any(ch in script_path for ch in "\r\n"):
                raise ValueError("Enter a valid script path")
            entry["scripts"][script_name.strip()] = CommentedMap({"script": script_path.strip()})
        diagnostics[name] = entry
        path = ["diagnostics", name]
    elif kind == "variable":
        target = diagnostics.get(diagnostic)
        if not isinstance(target, dict):
            raise ValueError("Select an existing diagnostic")
        variables = target.get("variables")
        if variables is None:
            variables = CommentedMap()
            target["variables"] = variables
        if not isinstance(variables, dict):
            raise ValueError("This diagnostic's variables must be a mapping")
        if name in variables:
            raise ValueError("This variable group name is already in use in the diagnostic")
        profiles = recipe.get("preprocessors") or {}
        if profile != "default" and (not isinstance(profiles, dict) or profile not in profiles):
            raise ValueError("Select an existing preprocessor")
        entry = CommentedMap()
        if short_name.strip() and short_name.strip() != name:
            entry["short_name"] = short_name.strip()
        if profile != "default":
            entry["preprocessor"] = profile
        variables[name] = entry
        path = ["diagnostics", diagnostic, "variables", name]
    else:
        if any("\n" in value or "\r" in value for value in (project, exp, ensemble, grid, mip)):
            raise ValueError("Dataset settings must be single-line values")
        if scope == "recipe":
            parent = recipe
            key = "datasets"
        elif scope in {"diagnostic", "variable"}:
            diagnostic_map = recipe.get("diagnostics")
            target = diagnostic_map.get(diagnostic) if isinstance(diagnostic_map, dict) else None
            if scope == "diagnostic":
                parent = target
            else:
                variables = target.get("variables") if isinstance(target, dict) else None
                parent = variables.get(variable) if isinstance(variables, dict) else None
            key = "additional_datasets"
        else:
            raise ValueError("Choose a valid dataset scope")
        if not isinstance(parent, dict):
            raise ValueError("Select an existing diagnostic or variable for this dataset")
        datasets = parent.get(key)
        if datasets is None:
            datasets = []
            parent[key] = datasets
        if not isinstance(datasets, list):
            raise ValueError(f"'{key}' must be a list")
        entry = CommentedMap({"dataset": name})
        if project.strip():
            entry["project"] = project.strip()
        if exp.strip():
            entry["exp"] = exp.strip()
        if ensemble.strip():
            entry["ensemble"] = ensemble.strip()
        if grid.strip():
            entry["grid"] = grid.strip()
        if mip.strip():
            entry["mip"] = mip.strip()
        datasets.append(entry)
        if scope == "recipe":
            path = ["datasets", len(datasets) - 1]
        elif scope == "diagnostic":
            path = ["diagnostics", diagnostic, "additional_datasets", len(datasets) - 1]
        else:
            path = ["diagnostics", diagnostic, "variables", variable, "additional_datasets", len(datasets) - 1]
    return _dump_edit(parser, recipe, source), path


def set_variable_profile(source: str, diagnostic: str, variable: str, profile: str) -> str:
    parser, recipe = _editable(source)
    profiles = recipe.get("preprocessors") or {}
    if profile != "default" and profile not in profiles:
        raise ValueError("Preprocessor profile not found")
    diagnostics = recipe.get("diagnostics") or {}
    variables = diagnostics.get(diagnostic, {}).get("variables") or {}
    if variable not in variables:
        raise ValueError("Variable not found")
    if not isinstance(variables[variable], dict):
        raise ValueError("Variable definition must be a mapping")
    _detach_anchored_containers(recipe, ['diagnostics', diagnostic, 'variables', variable, 'preprocessor'])
    variables = recipe['diagnostics'][diagnostic]['variables']
    if profile == "default":
        if any('preprocessor' in merged for merged in getattr(variables[variable], 'merge', [])):
            variables[variable]['preprocessor'] = 'default'
        else:
            variables[variable].pop("preprocessor", None)
    else:
        variables[variable]["preprocessor"] = profile
    return _dump_edit(parser, recipe, source)


def set_profile_order(source: str, name: str, custom_order: bool) -> str:
    parser, recipe = _editable(source)
    profiles = recipe.get("preprocessors") or {}
    if name not in profiles or not isinstance(profiles[name], dict):
        raise ValueError("Preprocessor profile not found")
    _detach_anchored_containers(recipe, ['preprocessors', name, 'custom_order'])
    profiles = recipe['preprocessors']
    if custom_order:
        profiles[name]["custom_order"] = True
    else:
        profiles[name].pop("custom_order", None)
    return _dump_edit(parser, recipe, source)


def move_profile_step(source: str, name: str, step: str, direction: int) -> str:
    if direction not in (-1, 1):
        raise ValueError("Direction must be -1 or 1")
    parser, recipe = _editable(source)
    profiles = recipe.get("preprocessors") or {}
    profile = profiles.get(name)
    if not isinstance(profile, CommentedMap) or not profile.get("custom_order"):
        raise ValueError("Enable custom order before moving steps")
    _detach_anchored_containers(recipe, ['preprocessors', name, step])
    profile = recipe['preprocessors'][name]
    steps = [key for key in profile if key != "custom_order"]
    if step not in steps:
        raise ValueError("Step not found")
    destination = steps.index(step) + direction
    if not 0 <= destination < len(steps):
        return source
    profile.insert(destination, step, profile[step])
    return _dump_edit(parser, recipe, source)


def edit_profile_fields(source: str, name: str, step: str, fields: dict[str, str], extra: str = "") -> str:
    from .catalogue import get_catalogue

    brick = next((item for item in get_catalogue()["bricks"] if item["name"] == step), None)
    if brick is None:
        raise ValueError("Choose a documented ESMValCore brick")
    missing = [parameter["name"] for parameter in brick["parameters"]
               if parameter["required"] and not fields.get(parameter["name"], "").strip()]
    if missing:
        raise ValueError("Required parameters: " + ", ".join(missing))
    parser = yaml_reader()
    parameters = CommentedMap()
    if extra.strip():
        try:
            parsed = parser.load(extra)
        except Exception as exc:
            raise ValueError(f"Invalid additional parameters: {exc}") from exc
        if not isinstance(parsed, dict):
            raise ValueError("Additional parameters must be a YAML mapping")
        parameters.update(parsed)
    for key, raw in fields.items():
        if not raw.strip():
            continue
        try:
            parameters[key] = parser.load(raw)
        except Exception as exc:
            raise ValueError(f"Invalid value for {key}: {exc}") from exc
    stream = io.StringIO()
    parser.dump(parameters, stream)
    return edit_profile(source, name, step, stream.getvalue())
