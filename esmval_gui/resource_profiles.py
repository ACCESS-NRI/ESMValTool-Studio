"""Reproducible Gadi resource estimates from PBS stdout/stderr accounting.

Refresh the bundled catalogue with:
python -m esmval_gui.resource_profiles LOG_DIRECTORY --source gadi:/scratch/iq82/output_rc4
"""
from __future__ import annotations

import argparse
import json
import math
import re
from functools import lru_cache
from pathlib import Path

CATALOGUE = Path(__file__).with_name("data") / "recipe_resources.json"
MOUNT_RE = re.compile(r"(?<![\w/])/(g/data|scratch)/([A-Za-z0-9_-]+)(?=/|\s|$)")


def storage_mounts(text: str) -> list[str]:
    return sorted({f"{'gdata' if kind == 'g/data' else kind}/{project}"
                   for kind, project in MOUNT_RE.findall(text)})


def size_gb(value: str) -> float:
    match = re.fullmatch(r"([\d.]+)\s*([KMGT]?)(?:i?B)?", value, re.I)
    if not match:
        raise ValueError(f"Invalid accounting size: {value}")
    return float(match[1]) * 1024 ** (" KMGT".index(match[2].upper() or " ") - 3)


def seconds(value: str) -> int:
    hours, minutes, secs = map(int, value.split(":"))
    return hours * 3600 + minutes * 60 + secs


def walltime(value: float) -> str:
    value = int(value)
    return f"{value // 3600:02d}:{value // 60 % 60:02d}:{value % 60:02d}"


def parse_logs(stdout: str, stderr: str, filename: str) -> dict:
    """Never use per-task ESMValCore memory estimates as whole-job peaks."""
    text = stdout + "\n" + stderr
    # Only the last accounting block belongs to the final run in an appended log.
    blocks = re.split(r"Resource Usage on\s+", text)
    accounting = blocks[-1] if len(blocks) > 1 else ""

    def field(label):
        match = re.search(re.escape(label) + r":\s*(\S+)", accounting)
        return match[1] if match else None

    recipe = re.findall(r"RECIPE\s*=\s*\S+/recipes/(\S+\.ya?ml)", stdout)
    path = recipe[-1] if recipe else Path(filename).stem + ".yml"
    requested, used = {}, {}
    for label, key, convert in (("NCPUs Requested", "ncpus", int),
                                ("Memory Requested", "memory_gb", size_gb),
                                ("JobFS Requested", "jobfs_gb", size_gb),
                                ("Walltime Requested", "walltime_seconds", seconds)):
        if field(label) is not None:
            requested[key] = convert(field(label))
    for label, key, convert in (("Memory Used", "memory_gb", size_gb),
                                ("JobFS Used", "jobfs_gb", size_gb),
                                ("Walltime Used", "walltime_seconds", seconds),
                                ("CPU Time Used", "cpu_seconds", seconds)):
        if field(label) is not None:
            used[key] = convert(field(label))
    exit_status = int(field("Exit Status")) if field("Exit Status") is not None else None
    success = exit_status == 0 and "Run was successful" in stdout
    failure = "walltime" if re.search(r"job killed: walltime", text, re.I) else (
        "memory" if re.search(r"job killed:.*(?:mem|vmem)", text, re.I) else "failed")
    status = "success" if success else failure if exit_status is not None else "incomplete"
    warnings = []
    suggested = {}
    complete = all(key in requested for key in ("ncpus", "memory_gb", "jobfs_gb", "walltime_seconds")) and all(
        key in used for key in ("memory_gb", "jobfs_gb", "walltime_seconds"))
    if complete:
        suggested = {"ncpus": requested["ncpus"],
                     "memory_gb": max(4, math.ceil(used["memory_gb"] * 1.2)),
                     "jobfs_gb": max(10, math.ceil(used["jobfs_gb"] * 1.2))}
        duration = max(600, math.ceil(used["walltime_seconds"] * 1.5 / 300) * 300)
        if not success:
            # Early failures are lower bounds, never evidence for smaller requests.
            suggested["memory_gb"] = max(suggested["memory_gb"], math.ceil(requested["memory_gb"]))
            suggested["jobfs_gb"] = max(suggested["jobfs_gb"], math.ceil(requested["jobfs_gb"]))
            duration = max(duration, requested["walltime_seconds"])
            if failure == "memory":
                suggested["memory_gb"] = math.ceil(max(requested["memory_gb"], used["memory_gb"]) * 1.2)
            warnings.append("Previous run did not complete successfully; these are starting requests, not measured requirements for a complete run.")
        suggested["walltime"] = walltime(duration)
        limits = {"ncpus": 48, "memory_gb": 192, "jobfs_gb": 400}
        if duration > 48 * 3600 or any(suggested[key] > limit for key, limit in limits.items()):
            warnings.append("Estimate exceeds Studio's supported resource limits; choose resources manually.")
            suggested = {}
    else:
        warnings.append("PBS accounting is incomplete; no resource defaults available.")
    # Software paths and the original runner's scratch outputs are not data mounts.
    paths = re.findall(r"/g/data/[^\s\"'<>),\]]+", text)
    data_paths = [p for p in paths if not any(part in p for part in (
        "/pixi_cache/", "/site-packages/", "/envs/", "/bin/", "/lib/"))]
    versions = dict(re.findall(r"INFO\s+(ESMValCore|ESMValTool):\s*(\S+)", stdout))
    parallel = re.findall(r"Running tasks using at most (\d+) processes", stdout)
    return {"recipe_path": path, "status": status, "exit_status": exit_status,
            "job_id": field("Job Id"), "date": accounting.split(":\n", 1)[0].strip() if accounting else None,
            "versions": versions, "max_parallel_tasks": int(parallel[-1]) if parallel else None,
            "requested": requested, "used": used, "suggested": suggested,
            "storage": sorted({mount for path in data_paths for mount in storage_mounts(path)}),
            "warnings": warnings, "logs": [filename, str(Path(filename).with_suffix(".err"))]}


@lru_cache(maxsize=1)
def catalogue() -> dict:
    return json.loads(CATALOGUE.read_text(encoding="utf-8"))


def configured_storage(effective: dict, projects: list[str]) -> list[str]:
    """Select data roots for recipe projects, plus global ancillary/download data.

    Includes legacy rootpath and modern projects.*.data. Do not copy output_dir
    or unrelated projects from the user's configuration into a job.
    """
    selected = [effective.get(key) for key in ("auxiliary_data_dir", "download_dir")]
    modern = effective.get("projects") or {}
    legacy = effective.get("rootpath") or {}
    for project in projects:
        if isinstance(modern, dict) and isinstance(modern.get(project), dict):
            selected.append(modern[project].get("data"))
        if isinstance(legacy, dict):
            selected.append(legacy.get(project, legacy.get("default")))
        elif isinstance(legacy, (list, str)):
            selected.append(legacy)

    def strings(value):
        if isinstance(value, str):
            yield value
        elif isinstance(value, dict):
            for child in value.values():
                yield from strings(child)
        elif isinstance(value, list):
            for child in value:
                yield from strings(child)

    return sorted({mount for text in strings(selected) for mount in storage_mounts(text)})


def combine_samples(samples: list[dict]) -> dict:
    """Prefer completed measurements to truncated attempts; retain all evidence."""
    successful = [sample for sample in samples if sample["status"] == "success"]
    candidates = successful or samples
    selected = max(candidates, key=lambda p: p.get("date") or "")
    result = {**selected, "suggested": dict(selected["suggested"]),
              "warnings": list(selected["warnings"]), "samples": samples}
    if all(p["suggested"] for p in candidates):
        result["suggested"] = {key: max(p["suggested"][key] for p in candidates)
                               for key in selected["suggested"]}
    else:
        result["suggested"] = {}
        result["warnings"].append("At least one relevant attempt exceeds supported limits or lacks accounting; review all recorded attempts before choosing resources.")
    result["storage"] = sorted({mount for p in samples for mount in p["storage"]})
    if successful and len(successful) != len(samples):
        result["warnings"].append("Other recorded attempts failed; defaults use completed runs.")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--source", required=True, help="Provenance label, e.g. gadi:/scratch/iq82/output_rc4")
    parser.add_argument("--output", type=Path, default=CATALOGUE)
    args = parser.parse_args()
    profiles = {}
    for path in sorted(args.directory.glob("*.out")):
        error = path.with_suffix(".err")
        profile = parse_logs(path.read_text(errors="replace"), error.read_text(errors="replace") if error.exists() else "", path.name)
        profiles.setdefault(profile["recipe_path"], []).append(profile)
    if not profiles:
        raise ValueError("No .out recipe logs found")
    result = {"schema_version": 1, "source": args.source,
              "policy": "Successful runs: retain allocated CPUs, memory/jobfs +20%, walltime +50% rounded up to 5 minutes (minimum 4 GB memory, 10 GB jobfs, 10 minutes). Failed runs retain at least the previous allocation. Dataset size, parallelism and software changes can change requirements.",
              "profiles": {path: combine_samples(samples) for path, samples in profiles.items()}}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"Wrote {len(profiles)} recipe profiles to {args.output}")


if __name__ == "__main__":
    main()
