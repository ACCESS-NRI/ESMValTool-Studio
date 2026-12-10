"""Read-only PBS review shared by the editor, batches and evaluation workers."""

from . import configuration, native, recipes, remote, resource_profiles


def runtime_checks(settings, graph, executable, submitting):
    """Compare visible installation metadata without running the job setup."""
    paths = sorted({item["path"] for diagnostic in graph["diagnostics"] for item in diagnostic["scripts"]})
    try:
        inspected = remote.inspect_scripts(settings.ssh_target, executable, [] if submitting else paths)
    except ValueError as exc:
        return [{"level": "warning", "label": "Runtime inspection", "detail": str(exc)}]
    checks = []
    if settings.config_file and inspected.get("config_mode") == "directory":
        checks.append({"level": "error", "label": "Configuration format",
                       "detail": "This runtime requires a configuration directory. Clear Config file and select its directory."})
    for path, found in inspected["scripts"].items():
        checks.append({"level": "ok" if found else "warning", "label": "Diagnostic script",
                       "detail": path if found else f"{path} could not be located in this session."})
    available = inspected.get("preprocessor_steps")
    if available is not None and not submitting:
        steps = {step["name"] for profile in graph["profiles"] for step in profile["steps"]}
        missing = sorted(steps.difference(available))
        if missing:
            checks.append({"level": "warning", "label": "Preprocessor steps",
                           "detail": "The visible ESMValCore installation does not list " + ", ".join(missing) + "."})
    return checks


def read_config(settings, check):
    path = settings.config_file or settings.config_dir
    try:
        files = configuration.load_remote_files(settings.ssh_target, path)
        return configuration.inspect_files(files)["effective"]
    except configuration.InvalidConfiguration as exc:
        check("error" if path else "warning", "Configuration", str(exc))
    except ValueError as exc:
        check("warning", "Configuration", f"{exc}. Check PBS storage for the configuration and its data roots.")
    return None


def recipe_storage(recipe):
    """Find literal run paths, ignoring documentation, prose and YAML comments."""
    mounts = set()

    def visit(value):
        if isinstance(value, str):
            mount = remote.path_mount(value)
            if mount:
                mounts.add(mount)
        elif isinstance(value, list):
            for child in value:
                visit(child)
        elif isinstance(value, dict):
            for key, child in value.items():
                if key not in ("description", "caption"):
                    visit(child)

    for section in ("diagnostics", "preprocessors", "datasets"):
        visit(recipe.get(section))
    return mounts


def recipe_projects(graph):
    datasets = (row["settings"] for row in graph["datasets"])
    variables = (row["detail"] for row in graph["variables"])
    return sorted({str(item["project"]) for item in (*datasets, *variables) if item.get("project")})


def check_data_roots(effective, projects, check):
    roots = effective.get("rootpath") or {}
    modern = effective.get("projects") or {}
    for project in projects:
        definition = modern.get(project) if isinstance(modern, dict) else None
        legacy = (roots.get(project) or roots.get("default")) if isinstance(roots, dict) else roots
        if not (isinstance(definition, dict) and definition.get("data")) and not legacy:
            check("warning", f"{project} data", "No data root for this recipe project was found in the visible configuration.")


def review(settings: remote.RemoteSettings, source: str, summary=None, *, submitting=False):
    remote.validate_resources(settings)
    summary = summary if summary is not None else recipes.summarize(source)
    checks = [{"level": "error", "label": "Recipe structure", "detail": message}
              for message in summary["messages"]]

    def check(level, label, detail):
        checks.append({"level": level, "label": label, "detail": detail})

    if checks:
        return checks, settings
    host = remote.submission_host(settings)
    check("ok" if host["pbs"] else "error", "PBS",
          "qsub is available." if host["pbs"] else "qsub is unavailable on the submission host.")
    check("ok" if host["staging"] else "error", "Working directory",
          f"Can stage the job under {settings.work_dir}." if host["staging"] else
          f"Cannot stage the recipe and PBS script under {settings.work_dir}. Check write permissions and the working directory mount.")
    checks.extend(remote.shared_output_checks(settings))
    groups = host["groups"]
    if not groups:
        check("error", "Project membership", "Could not verify the submitting account’s Unix groups. Retry the check on the submission host.")
    if settings.queue.startswith("express") and settings.walltime > "02:00:00":
        check("warning", "Express walltime", "This express job requests over two hours. PBS will apply the queue limits.")
    if settings.ncpus == 1 and settings.memory_gb > 32:
        check("warning", "Memory request", "This single-CPU job requests more than 32 GB. Review the CPU and memory estimates.")

    executable = host["executable"]
    if executable.startswith("/") and remote.COMMAND_RE.fullmatch(executable) and not settings.setup_command:
        settings = settings.model_copy(update={"esmvaltool_command": executable})
        check("ok", "ESMValTool", executable)
        if not submitting or settings.config_file:
            checks.extend(runtime_checks(settings, summary["graph"], executable, submitting))
    elif not settings.setup_command:
        check("warning", "ESMValTool", f"Could not locate {settings.esmvaltool_command} here. Check that it will be available in the PBS environment.")

    recipe = recipes.parse_recipe(source)
    required = set(remote.pbs_storage(settings)) | recipe_storage(recipe)
    suggested = set(filter(None, settings.suggested_storage.split("+")))
    is_native = native.has_native(recipe)
    if is_native:
        for message in native.workflow_errors(recipe):
            check("error", "Native workflow", message)
        if not settings.config_dir:
            check("error", "Native configuration", "Select the configuration directory containing the MOPPy data source.")

    # Recheck authorization against the actual PBS request before staging. Only
    # preflight adds suggested data roots to the request the user will review.
    if not submitting or is_native or settings.config_file or settings.config_dir:
        effective = read_config(settings, check)
        if effective is not None:
            projects = recipe_projects(summary["graph"])
            if not submitting:
                suggested.update(resource_profiles.configured_storage(effective, projects))
                check_data_roots(effective, projects, check)
            if is_native and settings.config_dir:
                try:
                    native_checks, mounts, native_suggestions = native.manifest_review(settings, recipe, effective)
                except ValueError as exc:
                    check("warning", "Native configuration", f"{exc}. Check the native input and grid projects in PBS storage.")
                else:
                    checks.extend(native_checks)
                    if submitting and mounts - required:
                        check("error", "Native storage", "Review the additional native storage before queueing: " + "+".join(sorted(mounts - required)))
                    required.update(mounts)
                    suggested.update(native_suggestions)

    if groups:
        roles = {settings.project: ["compute project"]}
        for mount in sorted(required):
            roles.setdefault(mount.split("/")[1], []).append(mount)
        missing = sorted(roles.keys() - groups)
        if missing:
            check("error", "Project membership", "The submitting account is missing these Unix groups: "
                  + ", ".join(f"{name} ({', '.join(roles[name])})" for name in missing) + ".")
        if not submitting:
            optional = suggested - required
            available = {mount for mount in optional if mount.split("/")[1] in groups}
            excluded = sorted(optional - available)
            if excluded:
                check("warning", "Suggested storage", "Omitted roots outside your Unix groups: " + "+".join(excluded)
                      + ". Check that the inputs are available through a requested project.")
            required.update(available)
        if not missing:
            verified = {settings.project} | {mount.split("/")[1] for mount in required}
            check("ok", "Project membership", "Verified Unix group membership for " + ", ".join(sorted(verified)) + ".")
    storage = "+".join(sorted(required))
    if storage:
        check("ok", "PBS storage", storage)
    check("warning", "Input files", "The PBS job checks runtime dependencies, diagnostic scripts and input files on its allocated storage.")
    return checks, settings.model_copy(update={"storage": storage, "suggested_storage": ""})
