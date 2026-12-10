"""Native ACCESS inputs through the existing MOPPy external data source.

Studio reads prepared manifests; MOPPy remains responsible for CMORisation,
model mappings, grid validation and conversion to Iris in the PBS job.
"""
from __future__ import annotations

from copy import deepcopy
import json
import re
import shlex
import sys
from fnmatch import fnmatchcase
from pathlib import PurePosixPath

from . import configuration, recipes, remote, resource_profiles

SOURCE_TYPE = "access_moppy.esmval.data_source.MoppyDataSource"
IDENTITY = ("project", "dataset", "exp", "ensemble", "mip", "short_name", "grid", "version", "frequency")
MODELS = {"ACCESS-OM3", "ACCESS-CM3"}

# Executed with the selected ESMValTool interpreter. No NetCDF fields are read.
_INSPECT = r'''
import contextlib, importlib.metadata, io, json, os, pathlib, sys
specs = json.load(sys.stdin)
result = {"entries": [], "errors": [], "versions": {}}
for name in ("ESMValCore", "ACCESS-MOPPy"):
    try: result["versions"][name] = importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError: pass
with contextlib.redirect_stdout(io.StringIO()):
    from esmvalcore.io.protocol import DataSource
    from access_moppy.esmval.data_source import MoppyDataSource
    import access_moppy.esmval.data_source as module
result["adapter"] = str(pathlib.Path(module.__file__).resolve())
readable = {}
for spec in specs:
    try:
        path = pathlib.Path(spec["manifest"])
        if path.stat().st_size > 8000000:
            raise ValueError("Manifest exceeds 8 MB")
        with contextlib.redirect_stdout(io.StringIO()):
            source = MoppyDataSource(name=spec["name"], project=spec["project"], manifest=str(path))
        if len(source.entries) + len(result["entries"]) > 500:
            raise ValueError("Choose a configuration with at most 500 native entries")
        for index, entry in enumerate(source.entries):
            paths = entry["files"] + [entry["grid_file"]]
            if entry.get("supergrid_file"): paths.append(entry["supergrid_file"])
            unchecked = set(paths) - readable.keys()
            if len(readable) + len(unchecked) > 20000:
                raise ValueError("Native input file check exceeds 20000 unique paths")
            for p in unchecked:
                readable[p] = pathlib.Path(p).is_file() and os.access(p, os.R_OK)
            missing = [p for p in paths if not readable[p]]
            facets = {"project": spec["project"], **entry["facets"]}
            selection = {k: entry[k] for k in ("index_selection", "depth_selection") if entry.get(k)}
            result["entries"].append({"source": spec["name"], "manifest": str(path), "index": index,
                "facets": facets, "selection": selection, "component": entry["component"],
                "file_count": len(entry["files"]), "missing_count": len(missing), "missing": missing[:5],
                "paths": paths, "grid_reference": entry.get("grid_reference"),
                "grid_identity_verified": entry.get("grid_identity_verified", False)})
    except Exception as exc:
        result["errors"].append(spec["project"] + "/" + spec["name"] + ": " + str(exc))
print(json.dumps(result))
'''.strip()


def source_specs(effective: dict, selected_projects: set | None = None) -> list[dict]:
    specs = []
    projects = effective.get("projects") or {}
    if not isinstance(projects, dict):
        raise ValueError("The configuration projects section must be a mapping")
    for project, definition in projects.items():
        if selected_projects is not None and project not in selected_projects:
            continue
        if not isinstance(definition, dict):
            continue
        sources = definition.get("data") or {}
        if not isinstance(sources, dict):
            continue
        for name, source in sources.items():
            if isinstance(source, dict) and source.get("type") == SOURCE_TYPE:
                path = source.get("manifest")
                if not isinstance(path, str) or not path.startswith("/") or "\0" in path:
                    raise ValueError(f"{project}/{name}: use an absolute manifest path in the Gadi configuration")
                specs.append({"project": project, "name": name, "manifest": path})
    if len(specs) > 20:
        raise ValueError("Select at most 20 native manifest sources")
    return specs


def inventory(settings: remote.RemoteSettings, *, effective: dict | None = None,
              executable: str | None = None, projects: set | None = None) -> dict:
    if settings.config_file:
        raise ValueError("Native ACCESS inputs require an ESMValCore configuration directory, not a legacy config file")
    if effective is None:
        if not settings.config_dir:
            raise ValueError("Select the Gadi configuration directory containing the MOPPy data source")
        effective = configuration.inspect_files(configuration.load_remote_files(settings.ssh_target, settings.config_dir))["effective"]
    specs = source_specs(effective, projects)
    if not specs:
        raise ValueError("No MOPPy native data source in the selected configuration (projects → data → moppy)")
    if not executable:
        executable = remote.probe(settings.ssh_target, settings.esmvaltool_command, remote.runtime_setup(settings),
                                  allow_fallback=not bool(settings.analysis3_module)).get("esmvaltool_path")
    if not executable or not executable.startswith("/") or not remote.COMMAND_RE.fullmatch(executable):
        raise ValueError("Select a working ESMValTool runtime before inspecting native inputs")
    python = str(PurePosixPath(executable).parent / "python")
    setup = remote.runtime_setup(settings)
    command = (f"set -e; {setup}; " if setup else "") + "export ACCESS_MOPPY_DISABLE_UPDATE_CHECK=1 PYTHONDONTWRITEBYTECODE=1; "
    command += f"{shlex.quote(python)} -c {shlex.quote(_INSPECT)}"
    try:
        result = json.loads(remote.execute(settings.ssh_target, command, json.dumps(specs), timeout=60))
    except (ValueError, RuntimeError, TimeoutError) as exc:
        raise ValueError(f"Could not inspect native inputs in the selected runtime: {exc}") from exc
    mounts = set(resource_profiles.storage_mounts(json.dumps(specs)))
    for entry in result["entries"]:
        mounts.update(resource_profiles.storage_mounts(json.dumps(entry.pop("paths"))))
        facets = entry["facets"]
        entry["facets"] = {k: v for k, v in facets.items() if k in (*IDENTITY, "timerange")}
    mounts.update(resource_profiles.storage_mounts(settings.moppy_source))
    result["storage"] = sorted(mounts)
    return result


def requests(source: str | dict) -> list[tuple[str, dict]]:
    """Expand explicit recipe scopes using Core's dataset-over-variable order."""
    recipe = recipes.parse_recipe(source) if isinstance(source, str) else source
    result = []
    diagnostics = recipe.get("diagnostics")
    if not isinstance(diagnostics, dict):
        return result  # The ordinary recipe structure check reports this.
    for diagnostic, definition in diagnostics.items():
        if not isinstance(definition, dict) or not isinstance(definition.get("variables"), dict):
            continue
        for name, variable in definition["variables"].items():
            variable = variable if isinstance(variable, dict) else {}
            datasets = [dataset for owner, key in ((recipe, "datasets"), (definition, "additional_datasets"), (variable, "additional_datasets"))
                        if isinstance(owner.get(key), list) for dataset in owner[key] if isinstance(dataset, dict)]
            for dataset in datasets:
                facets = {"short_name": name, **variable, **dataset}
                if facets.get("skip"):
                    continue
                start, end = facets.get("start_year"), facets.get("end_year")
                if start or end:
                    first, last = str(start or end), str(end or start)
                    facets["timerange"] = f"{first.zfill(4)}/{last.zfill(4)}"
                result.append((f"{diagnostic}/{name}", facets))
    return result


def is_native(facets: dict) -> bool:
    return str(facets.get("project", "")).startswith("native_") or (
        facets.get("dataset") in MODELS and not str(facets.get("project", "")).startswith("CMIP"))


def has_native(source: str | dict) -> bool:
    return any(is_native(facets) for _, facets in requests(source))


class UnresolvedPeriod(ValueError):
    """The requested period needs ESMValCore time resolution."""


def _months(value: str) -> tuple[int, int]:
    tokens = str(value).split("/")
    if len(tokens) != 2:
        raise UnresolvedPeriod("Use an explicit native timerange such as 1986/2005")
    months = []
    for i, token in enumerate(tokens):
        token = token.replace("-", "")
        if not re.fullmatch(r"\d{4}(?:\d{2})?(?:\d{2})?", token):
            raise UnresolvedPeriod("Use explicit years or months for native input checks")
        year, month = int(token[:4]), int(token[4:6]) if len(token) > 4 else (1 if i == 0 else 12)
        if year < 1 or not 1 <= month <= 12:
            raise ValueError("Invalid native timerange")
        months.append(year * 12 + month)
    if months[0] > months[1]:
        raise ValueError("Native timerange is reversed")
    return tuple(months)


# Read just the declared paths and facets with the submission host's Python.
# Resolving every filename (even with Path.resolve) would touch job-only mounts.
_MANIFEST_METADATA = r'''
import json, os.path, pathlib, re, sys
specs = json.load(sys.stdin)
result = {"entries": [], "errors": [], "incomplete_projects": [], "files_checked": False}
mount = re.compile(r"^/(g/data|scratch)/([A-Za-z0-9_-]+)(?:/|$)")
for spec in specs:
    try:
        path = pathlib.Path(spec["manifest"]).resolve()
        with path.open("rb") as stream:
            raw = stream.read(8000001)
        if len(raw) > 8000000:
            raise ValueError("Manifest exceeds the 8 MB review limit")
        manifest = json.loads(raw)
        entries = manifest["entries"]
        if manifest.get("schema_version") != 1 or not isinstance(entries, list):
            raise ValueError("Unrecognized native manifest format")
        if len(result["entries"]) + len(entries) > 500:
            raise ValueError("Manifest exceeds the 500-entry review limit")
        rows = []
        for entry in entries:
            paths = entry["files"] + [entry["grid_file"]]
            if entry.get("supergrid_file"):
                paths.append(entry["supergrid_file"])
            mounts = set()
            for value in [spec["manifest"], str(path), *paths]:
                match = mount.match(os.path.normpath(os.path.join(path.parent, value)))
                if match:
                    kind, project = match.groups()
                    mounts.add(("gdata" if kind == "g/data" else kind) + "/" + project)
            facets = {"project": spec["project"], **entry["facets"]}
            if not facets.get("exp") or not facets.get("frequency") or (facets["frequency"] != "fx" and not facets.get("timerange")):
                raise ValueError("Missing native manifest facets")
            rows.append({"facets": facets,
                         "storage": sorted(mounts), "file_count": len(entry["files"]),
                         "selection": {k: entry[k] for k in ("index_selection", "depth_selection") if entry.get(k)}})
        result["entries"].extend(rows)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        result["incomplete_projects"].append(spec["project"])
        result["errors"].append(f"{spec['manifest']}: {exc}")
print(json.dumps(result))
'''.strip()


def manifest_review(settings: remote.RemoteSettings, source: dict, effective: dict):
    projects = {facets.get("project") for _, facets in requests(source) if is_native(facets)}
    specs = source_specs(effective, projects)
    if not specs:
        raise ValueError("No MOPPy manifest was found in the visible configuration")
    required = set()
    suggested = set()
    for project in projects:
        sources = [spec for spec in specs if spec["project"] == project]
        target = required if len(sources) == 1 else suggested
        target.update(mount for spec in sources if (mount := remote.path_mount(spec["manifest"])))
    try:
        listing = json.loads(remote.execute(settings.ssh_target, "python3 -c " + shlex.quote(_MANIFEST_METADATA),
                                            json.dumps(specs), timeout=30))
    except (RuntimeError, TimeoutError, ValueError) as exc:
        return [{"level": "warning", "label": "Native manifest", "detail": f"Could not review native storage. Check PBS storage for input and grid files. {exc}"}], required, suggested
    for project in projects - {spec["project"] for spec in specs}:
        listing["incomplete_projects"].append(project)
        listing["errors"].append(f"No visible MOPPy manifest for {project}.")
    checks = check_requests(source, listing, required, suggested)
    return checks, required, suggested


def check_requests(source: str | dict, listing: dict, mounts: set | None = None,
                   derived_mounts: set | None = None) -> list[dict]:
    files_checked = listing.get("files_checked", True)
    checks = [{"level": "error" if files_checked else "warning", "label": "Native ACCESS", "detail": error} for error in listing.get("errors", [])]
    if files_checked:
        for error in workflow_errors(source):
            checks.append({"level": "error", "label": "Native workflow", "detail": error})
    native_projects = {e["facets"]["project"] for e in listing["entries"]}
    for label, facets in requests(source):
        if not is_native(facets) and facets.get("project") not in native_projects:
            continue
        prefix = f"{label} · {facets.get('dataset', 'native input')}"
        matches = [e for e in listing["entries"] if all(
            key not in facets or facets[key] is None or any(fnmatchcase(str(e["facets"].get(key, "")), str(q))
                for q in (facets[key] if isinstance(facets[key], list) else [facets[key]])) for key in IDENTITY)]
        if facets.get("force_derive") or (not matches and facets.get("derive")):
            if derived_mounts is not None:
                for entry in listing["entries"]:
                    if entry["facets"]["project"] == facets.get("project"):
                        derived_mounts.update(entry["storage"])
            checks.append({"level": "warning", "label": "Derived native input",
                           "detail": f"{prefix}: include storage for the component variables. ESMValCore resolves the derivation when the job runs"})
            continue
        if mounts is not None:
            for entry in matches:
                mounts.update(entry["storage"])
        if not matches and facets.get("project") in listing.get("incomplete_projects", []):
            continue  # An unavailable manifest may contain this input.
        if len(matches) != 1:
            checks.append({"level": "error", "label": "Native input", "detail": f"{prefix}: {len(matches)} matching manifest entries; select one exact variable, grid and version"})
            continue
        entry = matches[0]
        if entry.get("missing_count"):
            checks.append({"level": "error", "label": "Native files", "detail": f"{prefix}: {entry['missing_count']} unreadable input/grid files: " + ", ".join(entry["missing"])})
            continue
        try:
            if entry["facets"]["frequency"] != "fx":
                start, end = _months(facets.get("timerange", ""))
                first, last = _months(entry["facets"]["timerange"])
                if start < first or end > last:
                    raise ValueError(f"requested period exceeds manifest coverage {entry['facets']['timerange']}")
        except ValueError as exc:
            checks.append({"level": "warning" if not files_checked and isinstance(exc, UnresolvedPeriod) else "error", "label": "Native period", "detail": f"{prefix}: {exc}"})
            continue
        checks.append({"level": "ok", "label": "Native input", "detail": f"{prefix}: matched {entry['file_count']} declared files; {entry['facets']['exp']}"})
        if entry["selection"]:
            checks.append({"level": "warning", "label": "Native subset", "detail": f"{prefix}: manifest restricts the field: {json.dumps(entry['selection'])}. Use with the analysis for which this selection was prepared."})
    if not files_checked:
        if listing.get("incomplete_projects"):
            checks.append({"level": "warning", "label": "Native storage", "detail": "Manifest review is incomplete. Include the input and grid projects in PBS storage."})
        return checks
    checks.append({"level": "warning", "label": "Native validation scope", "detail": "Checked declared manifest identities, periods and readable paths. MOPPy CMORisation, data values, grid geometry and supplementary/derived inputs are validated when the PBS job runs. CM3 control runs retain their original experiment identity."})
    return checks


def add_input(source: str, diagnostic: str, variable: str, facets: dict) -> tuple[str, list]:
    for label, existing in requests(source):
        if label == f"{diagnostic}/{variable}" and all(existing.get(k) == facets.get(k) for k in IDENTITY):
            raise ValueError("This native input is already attached to the variable")
    parser, recipe = recipes._editable(source)
    path = ["diagnostics", diagnostic, "variables", variable]
    recipes._detach_anchored_containers(recipe, path)
    parent, key = recipes._node_parent(recipe, "variable", path)
    target = deepcopy(parent[key])
    if not isinstance(target, dict):
        raise ValueError("Choose an existing recipe variable with a definition")
    if getattr(target, "anchor", None):
        target.yaml_set_anchor(None)
    parent[key] = target
    if (target.get("short_name") or variable) != facets["short_name"]:
        raise ValueError("Choose a recipe variable with the same climate short_name as the native input")
    entry = {k: v for k, v in facets.items() if k in (*IDENTITY, "timerange")}
    # Core lets legacy years override timerange. Explicit nulls prevent inheriting
    # a comparison dataset's years without changing that dataset's own period.
    if "start_year" in target or "end_year" in target:
        entry.update(start_year=None, end_year=None)
    datasets = target.setdefault("additional_datasets", [])
    if not isinstance(datasets, list):
        raise ValueError("additional_datasets must be a list")
    if entry in datasets:
        raise ValueError("This native input is already attached to the variable")
    datasets.append(entry)
    return recipes._dump_edit(parser, recipe, source), path + ["additional_datasets", len(datasets) - 1]


_READ_RECIPE = r'''
import json, pathlib, sys
path, base = map(pathlib.Path, json.load(sys.stdin))
if path.suffix.lower() not in (".yml", ".yaml") or path.stat().st_size > 1000000:
    raise ValueError("Choose a recipe YAML file no larger than 1 MB")
import yaml
source = path.read_text()
recipe = yaml.safe_load(source)
resolved = {}
for diagnostic in (recipe.get("diagnostics") or {}).values():
    for script in (diagnostic.get("scripts") or {}).values():
        name = script.get("script")
        if isinstance(name, str) and (base / name).is_file():
            resolved[name] = str((base / name).resolve())
print(json.dumps({"yaml": source, "scripts": resolved}))
'''.strip()


def workflow_errors(source: str | dict) -> list[str]:
    """The archived CM3 audit stage needs its companion launcher and output tree."""
    recipe = recipes.parse_recipe(source) if isinstance(source, str) else source
    for diagnostic in (recipe.get("diagnostics") or {}).values():
        for script in (diagnostic.get("scripts") or {}).values():
            if PurePosixPath(str(script.get("script", ""))).name == "audit_russell_cm3_preproc.py":
                return ["This CM3 recipe is a preprocessing audit stage requiring its original audited launcher and companion outputs. Inspect its native inputs and add them to a diagnostic recipe instead."]
    return []


def read_prepared(settings: remote.RemoteSettings, path: str, script_root: str) -> dict:
    for value in (path, script_root):
        if not value.startswith("/") or any(c in value for c in "\0\r\n") or ".." in value.split("/"):
            raise ValueError("Enter absolute Gadi paths for the recipe and its diagnostic base directory")
    # ARE's module Python need not have PyYAML; Studio's own environment does.
    python = sys.executable if remote.execution_mode() == "local" else "python3"
    command = f"{shlex.quote(python)} -c {shlex.quote(_READ_RECIPE)}"
    try:
        result = json.loads(remote.execute(settings.ssh_target, command, json.dumps([path, script_root]), timeout=45))
    except (ValueError, RuntimeError, TimeoutError) as exc:
        raise ValueError(f"Could not open the prepared native recipe: {exc}") from exc
    parser, recipe = recipes._editable(result["yaml"])
    for diagnostic in (recipe.get("diagnostics") or {}).values():
        for script in (diagnostic.get("scripts") or {}).values():
            name = script.get("script")
            if name in result["scripts"]:
                script["script"] = result["scripts"][name]
    source = recipes._dump_edit(parser, recipe, result["yaml"])
    errors = workflow_errors(source)
    if errors:
        raise ValueError(errors[0])
    return {"yaml": source, "name": PurePosixPath(path).name, "summary": recipes.summarize(source)}
