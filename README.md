# ESMValTool Studio

A GUI for browsing ESMValTool recipes, building preprocessor profiles, and submitting bounded PBS jobs to Gadi. Run it locally over SSH, or use NCI ARE for direct PBS submission and viewing diagnostic outputs.

Studio opens on a recipe gallery with titles from each recipe’s YAML and example figures from the local
ESMValTool documentation. The library sidebar lists recipes alphabetically by title, with the file path underneath.
Search for title words in any order (for example, `metrics southern` finds *Southern Ocean Metrics*),
or search by path, variable name or CMIP code. Filter the collection and
select a card to open its recipe workspace on **About this recipe**, the first tab.
The **Pipeline** tab shows the recipe structure. In an authorized ARE session,
**Results** shows only that recipe's runs and outputs. **Recipes** returns to the gallery;
**Continue editing** reopens your current work. Recipes without a documented
figure remain available. A centred logo and circular loading indicator appear
while the library or a selected recipe loads.
**Save recipe to file**, **Save as…**, **Export notebook**, and **Submit to Gadi** appear in the open
recipe's header and apply to that recipe across its tabs.
The browser's **Back** and **Forward** buttons revisit Studio views, recipe tabs,
and evaluation panes without reloading the page or discarding current edits.
Identical recipe files appear once, using the shortest library path. Recipes
with different contents remain separate even when their titles or figures match.
Search by a copied recipe's folder to open that specific path and its run history.
Use **Start here** for example and basic evaluation recipes, **Recently used**
for recipes opened in this browser, and the star button to save **Favourites**.
Variable lists pair concise readable labels with CMIP codes. Recipe cards and compact graph nodes retain
CMIP codes; hover or keyboard focus reveals their full names. Variable details
show declared units when available, otherwise clearly labelled CMIP6 reference
units (not inferred output units). Unknown codes remain unchanged, with declared
variable metadata used when available. Variable filters accept names and codes.
Cards show the recipe description and declared variables. Figure badges identify
images from the documentation; these are examples, not results from your run.

## Diagnostic workspace

In **Evaluation blocks**, choose **Diagnostic code** on a recipe card or result
row to read its scripts directly. The same action is available in a shared
recipe's result header, including for readers without private run access.
This uses the same **Code & parameters** window as the recipe explorer, in
read-only mode, with script selection, syntax highlighting, recipe parameters
when available, copying and source downloads. Viewing does not change the
recipe or run. Personal runs use their saved
recipe references; the block's recipe gallery uses the latest run snapshot when
available. Current installation or referenced-file code is labelled separately
from published source copies. Shared CM3 blocks use their published diagnostic
source mappings, including recipes without output files. Missing sources are
reported explicitly; a shared recipe cannot grant access to a reader's private files.

Choose **Diagnostics → Create custom diagnostic…** to bring your own Python
analysis into the open recipe. The four-step wizard helps you:

1. Name the diagnostic and describe its method.
2. Connect existing variable inputs, define a new variable with a preprocessing
   profile, or explicitly choose no data inputs. New variables inherit recipe-wide datasets.
3. Import or paste a `.py` file, or use the editable scaffold. The guide explains
   `run_diagnostic`, `cfg['input_data']`, recipe parameters, output locations and
   provenance. Implement the scaffold's `calculate()` function before adding it.
4. Review static checks and the updated recipe YAML, then **Add to recipe**.

The wizard checks Python syntax without importing or executing your code.
Syntax errors and `NotImplementedError` placeholders block creation; interface
patterns and runtime dependencies are advisory checks, not a guarantee that the
diagnostic runs or that its science is correct. Scientific validation and a test
run with a small dataset remain necessary. See the
[ESMValTool diagnostic authoring guide](https://docs.esmvaltool.org/en/latest/community/diagnostic.html).
This wizard supports single Python files; supporting modules, data files and
packages must be available on the execution host. R and NCL remain available
through the existing script controls.

Closing the wizard keeps its draft in the current tab until the recipe is replaced
or the page reloads. Adding creates a local script revision and one undoable recipe
edit. Use **Code & parameters** for later changes, then **Save recipe to file**.
For SSH runs, copy the custom script to the execution host and update its recipe
path: Studio does not automatically transfer custom scripts or supporting files.

Open a recipe and select **Diagnostics** to see every diagnostic as a compact
**Inputs → Diagnostic → Outputs** row. Click an input to inspect its datasets and preparation,
**Method & settings** to read the diagnostic and edit its connections, or
**Explore outputs** for documentation and results. One detail panel opens at a
time, directly beneath its diagnostic. Output thumbnails open a larger preview
with its caption. These are labelled documentation examples, not run results.
Verified script associations take precedence over figure numbers. The Southern
Ocean front plots use these associations because their documentation captions
are swapped. Remaining numbered examples match diagnostics such as `Figure_1`;
unassigned images appear separately as recipe documentation examples.
Local YAML files open directly in this view. **Advanced tools** contains
the YAML editor, complete recipe graph, preprocessor builder and export options.
All recipe navigation tabs remain accessible from Diagnostics. Clicking outside
an open detail panel closes it and retains pending component edits.

**Code & parameters** opens an editor directly from a diagnostic. For diagnostics
with multiple scripts, select which script to edit. Parameters retain their
string, number, boolean or JSON types. **Apply changes** writes parameter edits
to the YAML. Changed code is saved as an immutable local revision, and that
script's YAML path is updated. The installed source and earlier revisions remain
available, so Undo and Redo restore the corresponding script references.
Python syntax is checked before saving; R and NCL code is saved without executing
it. Code drafts survive closing the editor during the current browser session.
The notebook exporter also includes the edited source.

Copies are stored in `ESMVAL_GUI_SCRIPT_COPIES_DIR`, or in the Studio state
directory under `script-copies` by default. A recipe referencing a local copy
needs that file available on the execution host; SSH submission does not yet
upload custom scripts or their supporting files automatically.

Each input row retains its experiment, member and period. **Effective settings**
shows the combined variable/dataset settings and the YAML source of each value;
dataset values take precedence over variable values. **Edit dataset** targets
that exact definition. Recipe-wide dataset edits affect every group that uses
the definition. YAML links select the corresponding source line.

Select a preprocessing profile for a variable group, or use **Edit preparation** to
open the existing builder. Profiles are shared by name; the workspace shows
how many groups use them. Core selects a profile for a whole variable group:
conflicting dataset-level profile declarations are reported, and their
assignment must be edited at the dataset definition. Different full pipelines
need separate variable groups compatible with the diagnostic script.

**Edit script & inputs** edits script parameters and selects input tasks with
checkboxes. Missing tasks and dependency cycles are reported. Explicit task
references follow diagnostic, script and variable-group renames; ambiguous
wildcard changes are refused with an explanation. Editing a shared YAML alias
creates a local definition instead of modifying the other alias locations.
Unknown settings remain in the YAML and in each component's **Advanced YAML**
editor. Changes use the existing Apply, Undo, Redo and Save controls.

**Read the method** reads the installed Python module's docstring;
**View code** opens the installed source. Expected scientific products and
requirements are not inferred from filenames: consult the linked recipe
documentation and examples, and use **Run results** for generated outputs.
This view resolves declared structure, not input files, CMOR defaults, derived
inputs or scientific compatibility. Recipes with duplicate keys remain readable
but require YAML editing. The local Core source/catalogue defines the displayed
semantics; validate against the target runtime before execution.

For an editor-only example, open
[`tests/fixtures/recipe_diagnostic_workspace.yml`](tests/fixtures/recipe_diagnostic_workspace.yml).
It contains illustrative datasets and scripts and is not a runnable science recipe.

## Export a recipe to Jupyter

Open a recipe and select **Export notebook** to download an `.ipynb` using the
current editor contents, including unsaved YAML edits. Open it in JupyterLab or
Jupyter Notebook with a Python kernel. The notebook starts with **About this
recipe**, including authors and references, followed by **Datasets →
Preprocessing → Diagnostic calculations → Plots**. The exported notebook stands
on its own without the original recipe YAML or a recipe dictionary at runtime.

The notebook uses **ESMValCore directly**: editable `Dataset(...)` definitions
include the inherited dataset and variable settings, `Dataset.load` loads Iris cubes, and
explicit `esmvalcore.preprocessor` calls apply each profile. `loaded` and
`processed` retain the cubes for inspection and plotting. Parameters, default
step order and custom order are preserved; rerunning preprocessing starts from
copies of the loaded cubes. Supplementary inputs such as cell-area weights are
resolved during loading. Ungrouped multi-model statistics are supported.

Python diagnostic scripts appear directly in editable code cells. Their CLI
entry points become reference comments (with the original source preserved in cell metadata), and
the next cell calls `main(cfg)` with metadata and NetCDF inputs created from the
processed cubes. Run each source/invocation pair before moving to the next
script. R and NCL scripts appear as reference text requiring adaptation to the
Python kernel. Missing sources and unsupported entry points are clearly marked.
Export does not run code or change the recipe's saved/unsaved state.

Exported code never imports or invokes ESMValTool. Common metadata, saving,
provenance and quickplot helpers are replaced with standalone code. Only the
definitions needed by each diagnostic are included, immediately beside it;
simple saving and plotting calls are expanded directly in the diagnostic.
There is no separate generic diagnostic-helper section. Imports are converted structurally,
including aliases and multiline imports. Diagnostics with unsupported helper
imports, relative imports, dynamic loading or external execution appear as
reference text only, with a conversion note and no executable invocation.
The final section previews saved PNG/SVG plots and provides space to explore the cubes.
The first cell also disables Core's optional discovery of the ESMValTool package
for that kernel. Start with a fresh kernel if ESMValTool has already been loaded.

Execution requires ESMValCore, Iris, Matplotlib, PyYAML and access to the
selected data. Dataset files and auxiliary files are not embedded. Derived variables, grouped or
special multi-dataset operations, per-dataset exclusions, loading-stage
overrides and diagnostic ancestor chains need explicit notebook adaptation;
unsupported operations stop rather than silently producing partial results.
Set configuration directories in the first cell, then run cells individually.
This version downloads the notebook; it does not launch a Jupyter server.

## GUI walkthrough

Follow the captioned, chaptered tour of the main Studio workflows (4 minutes 51 seconds). Click the preview to watch or download the VP8 WebM video.

[![ESMValTool Studio GUI walkthrough video](docs/media/esmvaltool-studio-walkthrough-poster.png)](docs/media/esmvaltool-studio-walkthrough.webm)

## Use Studio on NCI ARE

The shared pilot is installed at `/g/data/xp65/public/apps/esmvaltool-studio`.
You need an NCI account with access to the `xp65` filesystem. No personal
installation or manual changes to `~/ondemand` are required.

Open [ARE](https://are.nci.org.au/pun/sys/dashboard), choose **JupyterLab**, and
select your charging project, resources and walltime. Set the following fields,
expanding **Advanced options** for the module settings:

| Field | Value |
| --- | --- |
| Module directories | `/apps/Modules/modulefiles /g/data/xp65/public/modules` |
| Modules | `python3/3.11.7 esmvaltool-studio` |
| Storage | Include `gdata/xp65` for Studio and the working directory’s filesystem. Add other projects only for files you want to browse in ARE. |
| Python or Conda virtual environment base | Leave empty |
| Conda environment | Leave empty |
| Extra Jupyter arguments / Pre-script | Leave empty |

Click **Launch**, then **Open JupyterLab** when the session is running. Studio
opens directly using ARE's session login. Start a new session to use the shared
installation if an existing session was launched with different module settings.

The application and recipe library are shared; session credentials and job
records remain in your own account. Download edited recipes before the session
expires. Use **Delete** in ARE's Interactive Sessions to stop the job when done;
closing the browser tab does not stop it.

On ARE, **Submit to Gadi** uses `qsub` directly as your NCI account. The shared
module supplies the `conda/analysis3-26.10` runtime setup. Use **Check Gadi
environment**, select a working directory and configuration directory, then
**Review & check** before queuing a job. Each diagnostic is a separate PBS job
with its own requested resources and charging project.

In an authorized ARE session, open a library recipe's **Runs** tab to browse
its previous PBS submissions, including older pages of history. Each run opens
in **Results** or **Logs** within the run workspace, with the same selected run
retained between views.
**Logs** shows standard output and standard error separately, with an optional
follow-output setting. Active runs refresh every 30 seconds while a run tab is
visible; switching to editing or another page pauses polling. **Results** presents a dedicated figure gallery with the report’s title, description,
authors and references above the figures. Click a figure to open its captioned viewer;
search captions and filter by diagnostic or format without leaving Studio. Use **Files** to view
plots (including paged PDFs), inspect text/provenance, and download results.
Include the run's filesystem in ARE **Storage** to read results.

The global **Runs** workspace provides **Run history**, **Results** and **Logs**
with one selected run kept in context. Its scope selector switches between all
recipes and the current library recipe. Cross-recipe browsing includes local or
older submissions without a library recipe link. Recipe history matches the recorded library path, including
edited versions, rather than the recipe's display title. The original ARE
account restrictions apply to both global and recipe run views.

This pilot uses the existing JupyterLab tile without a VDI session. It does not
add a separate Studio tile. See the
[ARE deployment guide](deploy/are/README.md#shared-xp65-installation) for installation
details, troubleshooting and pilot limitations.

## Deploy locally

The GUI runs on your workstation or a trusted login machine. Gadi only needs an existing ESMValTool installation; the GUI sends recipes and PBS scripts there over SSH. Use Python 3.11 or newer, `git`, and OpenSSH. An ESMValTool or ESMValCore checkout on the GUI machine is optional, but provides the recipe library, local documentation, and the current preprocessor catalogue.

From a checkout of this repository:

```bash
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m unittest discover -s tests -q
.venv/bin/python -m esmval_gui
```

On Windows, run the equivalent commands in PowerShell:

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m unittest discover -s tests -q
.\.venv\Scripts\python.exe -m esmval_gui
```

The app opens at <http://127.0.0.1:8765>. Use `--no-browser` to start it without opening a tab, or `--port 8766` to choose another port. On startup, the server prints a random access token in the terminal. Enter that token in the browser to unlock the GUI; it is kept in the tab's session storage and changes when the server restarts. For a managed deployment, set `ESMVAL_GUI_ACCESS_TOKEN` to a secret of at least 32 characters before starting the server. Do not put the token in a URL or a shared log.

The server only accepts a loopback bind address. The API can submit and cancel Gadi jobs through your SSH account, so keep it on a trusted personal machine. For a remote GUI host, connect through an SSH tunnel instead of exposing the port:

```bash
# On your own computer, after starting the GUI on the remote host:
ssh -L 8765:127.0.0.1:8765 user@your-gui-host
```

Open <http://127.0.0.1:8765> in a browser on your computer. The GUI host needs outbound HTTPS access for ESGF lookup and outbound SSH access to Gadi for submission.

Use the **Night** button in the header to switch to the dark blue theme. The choice is saved in that browser and can be changed back with **Day**.

### Optional paths and state

Set these environment variables before starting the server when your checkouts are elsewhere:

| Variable | Purpose |
| --- | --- |
| `ESMVAL_GUI_RECIPE_ROOT` | ESMValTool `esmvaltool/recipes` directory |
| `ESMVAL_GUI_CORE_ROOT` | ESMValCore source/package directory for preprocessor documentation |
| `ESMVAL_GUI_DOCS_ROOT` | ESMValTool `doc/sphinx/source` directory for recipe descriptions and figures |
| `ESMVAL_GUI_ESGF_SEARCH_URL` | Trusted ESGF Search API endpoint; defaults to DKRZ |
| `ESMVAL_GUI_STATE_DIR` | Directory for local job records; defaults to `.esmval-gui/` in this checkout |

For example:

```bash
export ESMVAL_GUI_RECIPE_ROOT=/path/to/ESMValTool/esmvaltool/recipes
export ESMVAL_GUI_CORE_ROOT=/path/to/ESMValCore/esmvalcore
.venv/bin/python -m esmval_gui --no-browser
```

### Connect to Gadi

The GUI defaults to `gadi.nci.org.au`. Enter your NCI username in its separate field, or leave it blank only when the SSH config on the GUI host sets `User` for that host. An SSH alias such as `gadi` also works if you have defined one. Check that non-interactive SSH works from the same machine and account that starts Studio:

```bash
ssh -o BatchMode=yes your-nci-username@gadi.nci.org.au 'command -v qsub'
```

On Windows, run that check in PowerShell (use double quotes around the remote command). Windows 10/11 includes an OpenSSH client, but verify `Get-Command ssh` finds it. If the SSH agent service is stopped, start it in an Administrator PowerShell session, then load your key in your normal PowerShell session:

```powershell
# Administrator PowerShell, only if the service is disabled or stopped:
Set-Service -Name ssh-agent -StartupType Manual
Start-Service ssh-agent

# Your normal PowerShell session; replace the key name:
ssh-add "$env:USERPROFILE\.ssh\your_gadi_key"
ssh -o BatchMode=yes your-nci-username@gadi.nci.org.au "command -v qsub"
```

On macOS and Linux, load the key with `ssh-add /path/to/your/gadi-key` before starting Studio. Enter the passphrase in the terminal, never in the GUI. The corresponding public key must be authorized for your NCI account. Studio uses `BatchMode=yes`, so password-only SSH login cannot submit jobs. If Studio runs in WSL, configure SSH and its agent inside WSL; if it runs on a remote GUI host, configure them on that host. A key loaded only on the browser machine is not available to a different GUI server.

If **Queue job** fails, Studio keeps the error visible in the submission dialog and identifies whether it failed creating the Gadi directory, uploading the recipe or PBS script, or running `qsub`. A successful connection check only confirms SSH and PBS discovery; it does not test write access to the working directory or acceptance of the PBS resource request. If the connection drops during `qsub`, check `qstat` on Gadi before retrying to avoid a duplicate job.

Use **Check Gadi connection** in the **Submit to Gadi** dialog. The Gadi account must have an NCI project, PBS access, an `esmvaltool` executable, and an ESMValTool user config with the data roots needed by the recipe. Set the executable path or a one-line environment setup command in the dialog if it is not already on `PATH`. The GUI never requests, receives, or stores the private key or passphrase. In the dialog, choose the remote working directory, storage projects, and config file or directory before submitting.

For a short live demonstration, choose **Open ACCESS-NRI demo** in the recipe
library, then **Submit to Gadi → Review & check → Queue job**. This bundled recipe
plots BCC-ESM1 CMIP6 temperature for January 2000 and uses resource estimates from
its parent Python example in Felicity's logs. It does not require the CMIP7 data
now included in the upstream example. It needs a CMIP6 configuration pointing to
`/g/data/oi10/replicas` and Cartopy data on `gdata/xp65`.

Studio loads account defaults from `run-defaults.json` in `ESMVAL_GUI_STATE_DIR`
(local default: `.esmval-gui`; ARE default: `~/.local/state/esmvaltool-studio-are`).
Settings saves the compute project, runtime and configuration there. Account
values take precedence over old browser values; recipe resource estimates stay
per-run. Missing project, work directory or configuration is discovered when
opening submission. A provisioned profile can supply all fields without a
connection-check click. Compute projects are account-specific, not imposed on
other users. ARE needs the working directory to stage the recipe and PBS script. The batch job requests its own runtime and data storage.

The application is run from this checkout rather than installed as a Python package. If you update the checkout later, restart the server to load backend changes.

Library recipes now pre-fill Gadi resources from Felicity Chun’s bundled RC4 run history
(`/scratch/iq82/output_rc4`: 204 attempts covering 203 distinct recipe paths).
**Pre-fill from recipe run history** is enabled when opening the submission
dialog. The evidence panel shows the source, run outcome, measured usage and
historical parallelism. These are estimates for the recorded workload; review
them after changing datasets, years, diagnostics, software or parallelism.
Custom files and unmatched library recipes keep the fallback settings.

Completed runs retain the allocated CPU count and add 20% to PBS peak memory
and jobfs, with 50% extra walltime rounded up to five minutes. Minimum requests
are 4 GB memory, 10 GB jobfs and ten minutes. CPU counts are not inferred from
average CPU utilization. Failed runs retain at least their original requests;
walltime and memory limit failures get additional headroom. Missing accounting
or estimates exceeding supported limits require manual settings. PBS exit 0
alone is not treated as recipe success. Multiple attempts retain their evidence,
and completed runs are preferred when available.

Each batch job uses its own recipe estimate, shown in its row. Editing a resource
field overrides that field for every job in the batch; disabling history uses
the common fields for all jobs. Single-job fields remain directly editable.
Recipe estimates do not replace the browser's global fallback defaults.

Storage suggestions combine data paths observed in logs with the selected
recipe's data projects in the user's Gadi configuration during preflight
(`projects.*.data`, legacy `rootpath`, auxiliary/download directories), plus
absolute storage paths in the recipe. Runtime and working-directory mounts
remain included by the PBS generator. The original runner's software and output
paths are excluded from historical suggestions. Most stdout logs omit input
paths, so the log-derived list is incomplete; configured alternative roots may
include unused mounts, and symlink targets are not resolved. Studio checks the submitting account’s Unix groups for the compute project
and every mount in the PBS request. It omits inaccessible historical and
configured alternatives with a warning. A missing membership for a requested
project blocks submission. The PBS preview shows the reviewed storage list.

To refresh the bundled catalogue from a local copy of `.out`/`.err` files:

```bash
.venv/bin/python -m esmval_gui.resource_profiles /path/to/logs \
  --source gadi:/scratch/iq82/output_rc4
```

This writes `esmval_gui/data/recipe_resources.json`; restart Studio to reload it.
Raw logs and the original runner's full paths are not bundled. The resource
importer and UI regression checks run with the normal Python suite and
`node --test tests/test_resource_defaults.cjs`.

The recipe library is discovered from an installed `esmvaltool` Python package, or from a sibling `ESMValTool/ESMValTool/esmvaltool/recipes` checkout. Set `ESMVAL_GUI_RECIPE_ROOT=/path/to/recipes` to choose another collection. You can also open any local `.yml` or `.yaml` recipe from the browser. Filter the library by **Realm** and, under **Data filters**, by data project (including CMIP phases and observation projects), dataset name, and variable `short_name`. Multiple choices within a data filter match any choice; different filters combine. **All observations** covers the declared OBS, OBS6, obs4MIPs, and ana4mips projects; the latter contains reanalysis data. `native6` remains a separate project choice because its data type cannot be determined from that project label alone. Recipes without a declared realm are listed as **Realm unspecified**. These filters inspect recipe YAML locally; they do not query ESGF or verify data availability on Gadi.

Select **New recipe** to build a recipe from scratch. The guided form asks for documentation (including an author), one input dataset, and a first diagnostic and variable. It previews the YAML before creation. A script is optional while drafting; the guide opens a script form in the diagnostic inspector when one is needed. The script fields include a searchable picker of diagnostic scripts used by recipes in the local ESMValTool collection, with brief descriptions when available. After creation, the pipeline offers shortcuts for more datasets, variables and diagnostics. It also leads through creating a preprocessor profile and assigning that profile to a variable. Use **Save recipe** to keep the new recipe as a local YAML file.

When adding a dataset in either the new recipe builder or pipeline, use **Find on ESGF** to search by model name. Choose a project and optionally narrow by experiment, variable, or ensemble. Selecting a published record fills the editable dataset, project, experiment, ensemble, grid and MIP table fields. The new recipe builder also fills the first variable from the chosen record. Search includes current ESGF replicas and deduplicates identical records; it is a catalogue lookup, not a check that matching files exist on Gadi. Manual entry remains available if the index is unavailable or a dataset is not indexed. The default search node is DKRZ; set `ESMVAL_GUI_ESGF_SEARCH_URL` to a trusted ESGF Search API endpoint to use a different index.

The **About this recipe** tab displays the recipe's full description, source path, authors, maintainers, projects and references. Author names and citation titles are resolved from the adjacent ESMValTool `config-references.yml` and `references/*.bibtex` files. When a matching Sphinx page exists, the panel adds its overview when it gives more detail, links to the page and displays an example figure from the local documentation. Set `ESMVAL_GUI_DOCS_ROOT=/path/to/doc/sphinx/source` if the documentation is elsewhere. Figures from pages covering several recipes are identified as shared examples. If the local documentation is unavailable, the recipe metadata remains visible without a figure.

## Native ACCESS-OM3 and ACCESS-CM3 runs

Choose **Native ACCESS run** as the input source in **Add dataset** or
**New recipe** to reuse prepared MOPPy inputs on Gadi. Connection, configuration
and runtime are shared with submission through **Settings → Data and runtime**.
Use **Open YAML → From Gadi…** to open an existing prepared recipe, including
the native Russell workflow. Custom diagnostic paths are resolved from its
original project directory.

**Review & check** checks native manifest identities, declared time coverage
and readable input/grid files, and adds their storage mounts. Submission
rechecks the native inputs. MOPPy performs CMORisation in the PBS job. Existing
manifests may contain diagnostic-specific sections or depth slices, which the
picker displays. New runs require prepared manifests; CM3 component coverage
and control/historical identity remain specific to the selected run.

See the [native ACCESS guide](docs/native-access.md) for configuration,
the existing-run workflow, and validation limits.

## Arrange and edit the workspace

Drag a pipeline card's **⠿ handle** to move it freely. Focus the handle and use
arrow keys to move it by keyboard; Shift + arrow makes smaller moves, and Escape
cancels an active drag. Connections redraw as cards move. Positions are saved per
recipe in this browser; **Reset layout** returns to the columns. Moving cards
changes only the view, never recipe YAML, connections or processing order.
Preprocessor execution order is still controlled in the builder.

Use **Show connected only** to focus on the selected card's dependencies,
**Hide library** to give the pipeline more room, and drag the left edge of the
Details panel to resize it on larger screens. The resize control also supports
arrow keys. On smaller screens, **Show library** opens the library over the editor.

Component field edits remain as pending drafts when switching cards and can be
recovered after a tab reload. **Apply to recipe** updates the recipe; **Save recipe
to file** writes the applied YAML to disk. The pending-edits banner prevents a
save or run from silently omitting unapplied changes. Reset discards the selected
component's pending edits. **Undo** and **Redo** restore applied recipe edits;
Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z work when focus is outside a text field. History is
kept for the current recipe during this session, up to 50 edits. Text fields retain
their normal text undo behavior.

**Run on Gadi** starts with the recipe, resource summary, compute project and
working directory. Expand **Resource overrides** or **Connection and runtime**
to change the detailed settings. Review and preflight checks still precede queue
submission. Run history labels PBS state and exit status separately; exit zero
is not a scientific quality assessment. The log view explains recognizable memory,
walltime and missing-file problems while keeping the full logs available.

## Build preprocessors

The **Pipeline** separates datasets, named preprocessor profiles, variables and diagnostics. Select any card to trace its connected path with lines and fade unrelated cards. The inspector edits common settings as fields; **Advanced YAML** handles nested or uncommon settings. Apply a change to update the in-memory recipe. You can rename variable groups, profiles and diagnostics. Profile renames update variable references, and diagnostic renames update `ancestors`. Dataset links include recipe-level datasets and diagnostic or variable `additional_datasets`. Repeated definitions of the same model and project appear as one dataset group; choose the specific definition in the inspector before editing it. Select a variable to assign a profile; select a profile and open the **Preprocessor builder** for guided step editing. The builder can create profiles, search the 60 configurable bricks in the adjacent ESMValCore source, show each brick's description and parameter documentation, add/update/remove steps, and enable custom order with move controls. In standard mode, steps are shown in ESMValCore's execution order. Click **Edit YAML** above the pipeline to edit the entire recipe directly. The pipeline updates as the YAML changes, and syntax or structure issues appear beside the editor. **Save recipe** (Ctrl/Cmd+S anywhere in the recipe editor) saves the current YAML to a local file. In browsers with file picker support, choose a location on the first save; subsequent saves update that file. **Open YAML** also remembers the opened file for saving. Use **Save as…** (Ctrl/Cmd+Shift+S) to choose another file. Library recipes and recovered drafts ask for a destination on their first save. The **Unsaved** marker clears only after the file is successfully written; cancelling or a failed save keeps your edits. Browsers without file picker support download a YAML copy and retain the recovery draft because download completion cannot be confirmed. Edited drafts are kept in this browser tab's session storage for recovery after a reload, and switching recipes warns before discarding edits.

Select a diagnostic in **Overview graph** and click **View source** beside a script, or choose **Code & parameters** from its diagnostic bubble. Both open the same editable code and parameter view, with live syntax highlighting for Python, NCL and R, line numbers and **Copy source**. Highlighting runs locally with Pygments and needs no CDN or internet connection. Applying code changes creates a local script copy and updates the recipe; the installed script stays unchanged. Pending drafts follow the script between these views. Source is read from the local ESMValTool `diag_scripts` directory next to the configured recipe collection, or from copies created by Studio. Set `ESMVAL_GUI_RECIPE_ROOT` to the matching `recipes` directory when using a different installation. When viewing a saved evaluation run, Studio can also read absolute custom script paths recorded in that recipe snapshot, including scripts on mounted `/scratch` storage. This displays the current referenced file, not an archived copy of the code that ran. Code edits create local revisions and leave the referenced file and saved run recipe unchanged.

Use the **+** button in any pipeline column to add a dataset, preprocessor profile, variable, or diagnostic. New datasets can apply to the whole recipe, one diagnostic, or one variable. Variables are added under a chosen diagnostic and can use an existing preprocessor. A new diagnostic can start with an optional script; add variables and further settings afterward in the pipeline or YAML editor. Changes remain in memory until you download the YAML.

The brick catalogue is read from a local ESMValCore source checkout or installed package without importing its heavy runtime. `ESMVAL_GUI_CORE_ROOT=/path/to/esmvalcore` selects another source tree. A bundled catalogue snapshot keeps the builder usable without a checkout. The catalogue describes the local source version, so confirm compatibility with the ESMValCore version installed on Gadi before using newer steps.

## Submit to Gadi

Open **Settings → ESMValTool configuration** from anywhere in Studio to inspect `.yml` and `.yaml` ESMValTool settings from several local files, a selected local folder, or one file or directory on Gadi through your configured SSH alias. For Gadi, leave the path blank to use `ESMVALTOOL_CONFIG_DIR` or the standard user configuration location. No job is started when loading configuration. The file list shows merge order; move or remove files to inspect another order. Later files override earlier values while nested mappings merge. The view highlights project data sources, shows the merged settings and their source files, and lists overrides. Configuration text stays in browser memory and is not saved by the GUI. Values with credential-like names are masked in the view.

This is a view of the **selected files**, not a claim about every effective runtime option. ESMValCore defaults, other configuration directories and command line arguments may add or override settings. To inspect the settings intended for a particular Gadi run, load the same directory or file that you enter in the submission dialog, then add any additional configuration files in their intended priority order.

1. Load or open a recipe. Review and edit it in the **Pipeline** and **YAML** tabs.
2. Select **Submit to Gadi**, then **Check Gadi connection**. Local installations use your system SSH configuration; ARE uses PBS directly. The check detects the Gadi project, PBS and ESMValTool runtime when available.
3. Set walltime, CPUs, memory, jobfs and storage. Include every `/g/data` and `/scratch` project used by the executable, recipe data and output in **Storage**. Modern ESMValCore uses **Config directory**; older installations may require **Config file**. The connection check detects the runtime's format.
4. Select **Review & check**. Studio checks recipe structure, PBS availability, staging permissions and Unix group membership on the submitting host. It inspects visible configuration and installation metadata. Missing session access to runtime or input files produces a warning. The batch job runs the selected environment setup and opens its inputs. Review any warnings and select **Queue job**. Authorized ARE users can monitor status and output in **Runs**, where a queued or running job can also be cancelled. Other users can monitor their submitted jobs with Gadi’s PBS tools.

The GUI runs `esmvaltool run` inside a PBS job. It writes a copy of the current YAML to a unique directory under your working directory and directs results into that run's `output/` directory. Live logs and an exit-code marker remain with the run. Job records live in `.esmval-gui/` for local installations or `~/.local/state/esmvaltool-studio-are` on ARE. Run history and output previews are restricted to authorized ARE users; older SSH jobs retain their original transport. Open **Results** in the recipe workspace, **All results** from the main navigation, or **Results** on a run to explore a dedicated figure gallery. Studio extracts the title, description, authors, references, diagnostic groups and captions from ESMValTool’s `index.html` as structured data. Search captions, variables or file names, filter by diagnostic or format, and click a figure for a larger view with previous/next navigation, actual-size zoom, PDF pages, and downloads of the original figure and its citation/provenance files. Figures load through Studio’s authenticated output API, so viewing them does not follow report links into a Jupyter token page. The gallery does not embed or execute the report HTML and needs no report CDN assets. Images load on demand, twelve figures per page, with the existing 25 MB preview limit per file. Missing or oversized previews show an explanation; original files remain downloadable. Runs without an HTML report still show their available figures. **Refresh results** or **Reload gallery** updates the collection. Choose **Files** to inspect individual data and text outputs. The original report and output files remain unchanged.

## Share existing results

In ARE, open **Evaluation blocks** and choose **Load a shared space…** from the
**Space** selector. Enter a name and an existing project directory. Choose
**Personal space** or a saved shared space from the same selector to switch
collections without leaving Evaluation blocks.
For CM3 outputs on `zv30`, an example is `/g/data/zv30/esmvaltool-results` with
Unix group `zv30`; use the directory agreed with the project team. Include
`gdata/zv30` in ARE **Storage**. Studio saves this choice for your account.

The CM3 examples published on 8 December 2026 use that directory: **PD control**,
**PI control**, **January 2025**, **August 2025**, **January 2026**, and **June 2026**.
Each shared block contains its 21-recipe roster and available results, including
failed outcomes; entries without outputs or confirmed exit status remain
**unknown**. In **Evaluation blocks → Space → Load a shared space…**, enter
`/g/data/zv30/esmvaltool-results`; leave the group blank for viewing. The shared
Studio installation also needs `gdata/xp65` in ARE Storage and xp65 membership.
The copies are readable by `zv30` members and are independent of the publisher's
private history and scratch directories. Each `studio-*` directory also contains
`recipe-block.json` and saved YAML under `recipes/`. The **CM3 diagnostic source
code** shared entry contains the diagnostic scripts, helpers, recipe-to-script
mapping, source hashes and a downloadable archive. In an individual recipe's
**Files** view, search for `diagnostic-source` to read its scripts or download
`source-bundle.zip`. All sources, including code for recipes without outputs,
are also under `/g/data/zv30/esmvaltool-results/diagnostic-sources`. The source
manifest distinguishes verified campaign hashes from runtime source snapshots.
Review account-specific configuration, native adapter and output paths before
reusing those recipes.
These are dated snapshots, so later runs need a new publication.

To publish a completed run, open its **Results → Transfer results to a shared
space**, select the saved destination and choose **Copy results**. The copy
includes the run's complete `output/` tree: figures, reports, data and provenance.
The source stays in place. Each transfer creates a new `studio-…` directory
with a small portable manifest; it does not copy private job records, PBS scripts
or logs outside `output/`. Files use mode 0640 and directories 2750 with the
selected group. You must belong to that group, be able to write the destination,
and the group must be able to browse it. Existing permissions are not changed.

Share the **space directory path** with readers. In their own ARE Studio session,
they choose **Evaluation blocks → Space → Load a shared space…**, using that path; the group
field can be left blank for viewing. Readers can open the figure gallery, inspect
files and download outputs without the original run, its private directory, or
access to the Runs/Recipe monitor allowlist. They still need normal filesystem
access to the shared project and its ARE storage mount. This view lists results
published by Studio, not arbitrary directories of historical output. **Forget
bookmark** removes only the reader's saved choice, never shared files.

Transfers continue if the browser closes, but the ARE session must stay running.
Progress and failures appear beside the transfer controls. Partial copies are
hidden until publication; failed transfers are cleaned up where possible. A
server restart marks an unfinished transfer as interrupted; it is not resumed
automatically. Its hidden `.studio-transfer-…` directory may require cleanup by
the owner before retrying if storage is tight. Symbolic links and special files
are rejected rather than copied outside the output tree. Runs must have a known
finished, failed or cancelled state before transfer. Up to two transfers can run
at once per server.

To share a **full evaluation block**, open **Evaluation blocks → Runs & results**,
choose the evaluation run, and expand **Share this evaluation block**. Select a
saved space and choose **Copy all N recipes**. This includes every recipe in that
run, regardless of the current result filter or page. Each historical evaluation
run is a separate snapshot; the editable block definition and other run versions
are not changed or included.

The shared block contains its name, description, release label, evaluation date,
recipe outcomes and all available output files. Failed, blocked, unsubmitted and
empty recipes remain in the summary with their outcome or an explanation.
Studio rechecks submitted jobs before copying; active or uncertain jobs must be
resolved first. An inaccessible output or failed copy prevents publication of
the whole new block. Private job settings, scheduler logs and preflight error
details are not added to the shared summary.

Readers select a shared space in **Evaluation blocks**, open a block in the
sidebar, and use the same **Recipes**, **Definition**, and **Runs & results**
tabs as personal blocks. Shared snapshots are read-only, with output previews,
outcome counters, and **Gallery**/**Table** views. Select a recipe to view its
figure gallery and files; **Back to evaluation block** returns to the collection.
**Export report JSON** exports the full recipe roster and outcomes. Original run
directories and the publisher's private evaluation history are not required.

## Recipe monitor pilot

The main Studio navigation provides **Recipes** and, for authorized ARE
accounts, **All runs**, **All results**, **All logs**, and **Recipe monitor**. These Studio-wide views
can be opened without selecting a recipe. Returning to Recipes preserves the
open recipe, its edits, and its selected editor tab.

**Recipe monitor** shows every library recipe in a searchable, paginated
table, with status filters, its latest linked Studio run, requested resources,
and PBS-reported CPU time, memory, walltime and jobfs usage. **Run…** opens the
existing resource selection and preflight review; **Details** opens the run's
logs and outputs. Opening the pane, changing pages, or choosing **Refresh visible
runs** checks the displayed runs. Filtering shows saved values; refresh to update
the filtered rows. Check and usage timestamps distinguish saved samples from
current information. Missing usage is shown as **—**, never as zero.

Use **Last run status** to filter **Failed**, **Succeeded**, **Not run**,
**Active**, **Cancelled**, or **Unknown / unchecked**. Succeeded requires a
confirmed zero exit status; Not run means no linked Studio run is recorded for
that recipe. Filters apply to each recipe's latest run and combine with the
recipe search. **Select all matching** selects the filtered recipes across pages
for a batch review.

**Runs**, **Results**, **Logs**, and **Recipe monitor**, including their run-history,
log, cancellation, output and report APIs, are available only in an authenticated
ARE Studio deployment to accounts on the allowlist. The default allowed account
is **`rb5533`**. The ARE launcher marks the backend deployment and enables direct
PBS execution and proxy XSRF protection. Direct execution mode alone does not
enable these views. Standalone Studio clears any inherited ARE deployment marker;
connecting it to Gadi over SSH cannot unlock them.

Studio verifies the server process's effective operating-system account. Browser
username fields, `$USER`, and `$LOGNAME` are not identity evidence. ARE launches
an individual password-protected server as the session owner, so the check applies
to that owner's account. The navigation stays hidden until the backend grants
access. On ARE, a denied account sees an access message and can retry; local
installations show no monitor access prompt and make no monitor SSH probes.

Administrators can set `ESMVAL_GUI_RECIPE_MONITOR_USERS` to a comma-separated
allowlist before starting Studio; an empty value disables access. Restart the
server after changing it. The same allowlist applies to Runs, Results, Logs and Recipe
monitor. Recipe editing and the existing single-recipe submission dialog remain
available locally and to other users. Those users can track submitted jobs with
Gadi's PBS tools; Studio does not expose their run-history views.

Open **Settings** in the main Studio navigation to set the **Default Gadi compute
project** for single recipes, selected batches and Run all. The chosen project
is shown in the navigation and in each submission review. Changing the compute
project in either Settings or the run dialog updates the shared default and
requires a new preflight review. It is saved in the Studio account state directory and restored across browsers
and new ARE sessions;
existing queued/running jobs retain their submitted project. Working directory
and storage remain separate run settings.

New library submissions record the recipe's relative library path, including
when its YAML has been edited. The table uses the latest submission per path in
this Studio account's full stored history. Earlier runs without that link and
uploaded recipes remain in **All runs**; jobs submitted outside Studio are not
imported. Resource samples are saved when Studio checks a run. Saved samples
survive PBS history expiry, but final usage cannot be recovered if Studio never
collected it before expiry. This pane reports PBS usage, not NCI billing or
project-wide service-unit accounting.

Choose **Gadi analysis3 version** to list and select an available module from
Gadi. **Reload versions** refreshes the list. The selection applies to both
preflight and submission, replaces a previously selected executable or setup
command, and is recorded with the job. The PBS script loads the chosen module
in a fresh module environment and includes `gdata/xp65` storage. The shared
Studio installation also uses that mount in ARE. See the
[ACCESS analysis3 environment guide](https://docs.access-hive.org.au/getting_started/environments/)
for the module and storage requirements. **Current / custom environment** keeps
the editable runtime settings in the submission dialog.

Tick individual recipes, use the header checkbox for the current page, or
choose **Select all matching** for all filtered results across pages. Selection
survives filtering and page changes, with a count of selected recipes hidden by
filters. **Run selected** reviews that selection; **Run all recipes** reviews
the entire library regardless of filters. Each recipe becomes one PBS job with
the same per-job resources, configuration and analysis3 version. Monitor runs
use library YAML snapshots; unsaved editor changes are not included.

The dialog lists the exact recipes and resource settings. **Review & check**
checks every recipe without submitting any jobs. Each row shows its result.
**Queue N ready jobs** submits the ready recipes sequentially. Blocked recipes
remain in the selection for correction. Changing settings requires a fresh review. Keep the tab
open until it finishes. **Stop after current requests** stops further checks or
submissions; it does not cancel jobs already queued. Any submission failure
stops the remaining batch and shows partial results. Studio does not retry an
uncertain submission automatically: check Runs and Gadi `qstat` before retrying.
Successfully submitted recipes are removed from the selection.

## Evaluation blocks

Open **Evaluation blocks** to save a named collection of library recipes. Search
and select recipes, optionally add one dataset as a YAML mapping of facets, and
choose the output directory on Gadi. The dataset is appended to the top-level
`datasets` list of each recipe; existing model and reference datasets are retained.
**Preview recipe YAML** shows the prepared input without editing the library.
Recipes with ambiguous duplicate YAML keys cannot be modified this way and remain
blocked in the evaluation report.

Saved blocks open a **Recipes** gallery with the same example figures as the
general recipe gallery. **Definition** provides cards with **Include in block**
checkboxes. Open a card to see **Results** first, scoped to that recipe in that
block. The sidebar lists only the block's recipes; selecting another opens its
latest submitted run. **Back to [block name]** returns to the block without losing
its unsaved selection, dataset settings, or gallery search.

Use **Run of this recipe** in Results to choose a previous run. The pipeline and
YAML views follow its saved snapshot when available. Runs without a YAML snapshot
still have their own Results, Run history and Logs workspace. No saved runs shows
an empty result view, without displaying another recipe's outputs. If a run has
plots but no HTML report, Results shows the available figures with file names until
report captions and metadata become available.
**Open current block recipe** in the editing views returns to the prepared
definition. **Changes** compares the open YAML with the library or another saved
version; historical snapshots default to the preceding available run. Snapshots
remain available even if the library recipe has been removed. Edits in the
workspace are a working copy and do not alter saved snapshots or the block;
use **Save as…** to keep them.

**Private** creates owner-only run directories. **Shared** requires an existing
destination accessible to a Unix group you belong to. New runs use that group,
group-readable files and directories, and no group write access. Studio checks
the destination before submission and does not change existing directory
permissions. Mount the chosen filesystem in ARE Storage. Shared output files are
accessible on Gadi; block definitions and Studio history remain account-specific.

**Save & review run** opens the resource and runtime review. **Review & check**
creates saved recipe snapshots and checks every recipe; **Queue ready jobs** then
submits the ready recipes, retaining blocked recipes in the report. A stopped or
interrupted preflight can continue from **Runs & results → Check remaining
recipes**. Each run stores its block definition, recipe hashes, resources, checks
and PBS job links. Submission continues in the ARE server if the browser closes;
keep the ARE session running. Stopping further submissions does not cancel jobs
already queued. Uncertain submissions are never retried automatically.

**Runs & results** lists earlier evaluations, pass/fail/blocked counts, and links
to each recipe's results, logs and saved YAML. Switch between **Gallery** and
**Table**; opening a run's recipe uses that run's snapshot. Active statuses refresh in batches
while the panel is visible; **Refresh all statuses** updates the complete run.
**Export report JSON** saves the current report. Passed means ESMValTool finished
with exit code 0; it does not validate scientific correctness.

Use **Remove block** to remove a saved block and all its evaluation run history,
or **Remove run** to remove only the selected run. Recipe cards in **Recipes**
offer **Remove from block**, which updates the saved selection while keeping
historical runs. In a run's **Gallery** or **Table**, **Remove from run** removes
only that recipe's entry from that run. Each action asks for confirmation.
Empty blocks can be kept, but need a recipe before starting a new run.
Removal never cancels PBS jobs or deletes library recipes, output files, job
records or shared copies. Local snapshots are retained internally, and removed
entries are excluded from evaluation history, counts, exports and submissions.
Wait for active preflight checks and submissions to finish before removing a
run or its entries; use **Stop further submissions** to stop the queue first.

**Release test** selects every path in the loaded recipe library, including
copied paths hidden by the ordinary gallery. Add a version label and choose the
matching ESMValTool runtime when reviewing the run. The label does not install or
switch library versions. Definitions can be saved locally; running and monitoring
evaluations use the same ARE account allowlist as Recipe monitor.

## Scope and limitations

- The pipeline view summarizes datasets, named preprocessor profiles, variables, diagnostics and scripts. ESMValCore chooses preprocessor order unless the recipe enables `custom_order`.
- Node and step editing use `ruamel.yaml` to preserve comments outside the edited definition and comments retained in its editor. Fifteen recipes in the bundled checkout have duplicate YAML keys or merges; the GUI can load, inspect, edit as raw YAML, save and submit those, but does not offer node or step form editing for them.
- **Check structure** validates YAML, basic section shapes, named preprocessors, script paths and exact diagnostic/script ancestor references. The Gadi preflight inspects selected config roots and installed components without starting a job. ESMValCore still validates full recipe semantics and exact input-file availability when a job starts; the GUI does not yet guarantee that every requested facet exists under a configured data root.
- Queue limits can change. PBS is authoritative for queue and project limits; the form applies conservative local bounds and reports `qsub` errors.

Run local checks with `.venv/bin/python -m unittest discover -s tests -v`.

## Licence

Except where otherwise noted, this repository is licensed under the [Apache License, Version 2.0](LICENSE).

Third-party software, material, and datasets retain their original licences and attribution requirements.
