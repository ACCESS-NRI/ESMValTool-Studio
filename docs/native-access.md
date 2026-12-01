# Native ACCESS runs

Studio can run recipes against prepared native ACCESS-OM3 and ACCESS-CM3
inputs through `access_moppy.esmval.data_source.MoppyDataSource`. This reuses
the MOPPy CMORisation workflow used by the Ocean evaluation Russell runs.
MOPPy performs variable mapping, CMORisation and Iris conversion in the job;
Studio selects inputs and submits the recipe through its normal PBS runner.

## Open an existing native recipe

1. In **Settings → Data and runtime**, choose the Gadi connection, the run's
   **configuration directory** and its Analysis3/custom runtime. For a development
   MOPPy checkout, set **MOPPy source directory** to the directory containing
   `access_moppy` (usually `src`). Leave it blank when the adapter is installed.
2. Open the arrow beside **Open YAML** and choose **From Gadi…**. Enter the
   prepared recipe path. For custom scripts, set the base directory to the
   project directory from which the existing workflow ran. Studio resolves
   scripts found there to absolute paths; installed script names remain unchanged.
3. Review the recipe, then use **Submit to Gadi → Review & check**. The same
   connection, data configuration and runtime are used for discovery and submission.

Opening a recipe creates an editable copy in the browser. Saving uses the
normal **Save recipe** workflow. The original remote recipe is not edited.
Submission uses a fresh Studio output directory; the selected run configuration
is read in place. Custom scripts and manifests must remain available on Gadi.
Import a standalone ESMValTool recipe. Multi-stage comparison/audit launchers
are separate workflows. In particular, the archived CM3 preprocessing audit
recipe depends on its original instrumented launcher and writes companion
outputs; Studio rejects that stage as a standalone run. Its manifest inputs
can be selected for ordinary diagnostic recipes.

## Add a native input to another recipe

In the pipeline, choose **+ Dataset → Input source → Native ACCESS run**.
Use **Data settings** to select the prepared run's configuration, then
**Inspect inputs**. Choose the native input and the matching recipe variable,
then use the normal **Add dataset** button. Repeat for each required variable.
Existing model and reference inputs remain.

The **New recipe** builder offers the same input-source choice under
**Choose input data**. Selecting a native input fills the first variable and
keeps its exact experiment, MIP table, grid, version, frequency and period in
the recipe preview. Switching back to **Published / manual** restores the
usual ESGF search and editable dataset fields.

Manifest entries can describe sections or depth slices prepared for a specific
diagnostic. Studio displays these restrictions. Use a full-field manifest for
an analysis requiring the full field; changing recipe facets does not undo a
manifest's spatial selection. A new experiment needs its own correctly prepared
MOPPy manifest, including grid and model identity. Studio does not infer these
from an arbitrary output folder or treat every recipe as compatible.

The selected runtime/configuration settings are retained in this browser and
are also visible in **Submit to Gadi**. Before running a different experiment,
select its configuration. Include every project's data sources in a combined
configuration when mixing CMIP, observations and native inputs.

## Configuration and runtime

Use an ESMValCore runtime supporting external data sources (the existing Gadi
workflow was verified with ESMValCore 2.15) and a MOPPy build providing the
adapter. The original implementation was developed in ACCESS-MOPPy PR #836;
the presence of `access_moppy.esmval.data_source.MoppyDataSource` in the selected
runtime is checked directly, rather than inferred from a version string.

The existing run configuration can be reused. A minimal project declaration
has this shape; replace the manifest path with the prepared run's absolute
Gadi path:

```yaml
projects:
  native_om3:
    cmor_table:
      type: esmvalcore.cmor.table.CMIP6Info
      paths: [cmip6/Tables, cmip6-custom]
    preprocessor_filename_template: '{project}_{dataset}_{mip}_{exp}_{ensemble}_{short_name}_{grid}_{version}'
    data:
      moppy:
        type: access_moppy.esmval.data_source.MoppyDataSource
        manifest: /path/to/prepared/manifest.json
        priority: 1
```

For CM3, use the project declared by its manifest, usually `native_cm3`.
Retain the manifest's actual experiment identity. The validated CM3 Russell
example is a present-day control, not historical forcing. Its ocean and
atmospheric coverage does not imply sea-ice or biogeochemistry coverage;
the earlier workflow left CM3 sea-ice geometry and missing carbon/pH inputs
unresolved. Atmospheric inputs prepared as ordinary CMOR files continue to
use their existing local data-source configuration.

## Checks and limits

Preflight instantiates the selected MOPPy adapter, validates its manifest,
checks that declared native input and grid paths are readable, matches every
explicit native recipe input to a unique entry, and checks that the requested
period lies within the declared coverage. Storage suggestions include resolved
native file/grid paths as well as manifests and the selected MOPPy source.
The same native checks run again before upload and `qsub`, including for
batch/evaluation submissions. Missing storage requires another review.

These are metadata and file-access checks. They do not load NetCDF fields,
run CMORisation, certify scientific suitability, or resolve all derived and
supplementary inputs. MOPPy and ESMValCore perform those operations in the PBS
job. Manifest inspection is bounded to 20 sources, 500 entries, 8 MB per
manifest and 20,000 file-path checks. Large archives should use manifests for
the variables and periods actually needed by the evaluation.

This feature works through SSH locally and through direct execution on ARE.
On ARE, the input, grid, configuration and software filesystems must also be
mounted in the interactive session for inspection.

## Gadi execution verified

On 29 November 2026, Studio's import, preflight and submission backend completed
all **14 supported native OM3 Russell groups** on the 25 km WOMBATlite experiment
`MC_25km_jra_iaf+wombatlite-test4-d28e0359`, covering 1986–2005. This comprises
13 new PBS jobs plus the earlier verified Figure 3b job; every recipe exited 0.

A separate PBS validation job compared all 43 NetCDF outputs (14 diagnostic
products and 29 preprocessed fields) with the earlier Ocean evaluation suite.
Values, masks, dimensions, units and calendars matched exactly. All 14 PNGs
were also byte-identical. The [test record](../output/native-access/russell-suite/README.md)
and [plot gallery](../output/native-access/russell-suite/index.html) include
each job ID, walltime, comparison and log.

Figures 4, 6a and 6b needed copied manifests with inactive staggered-grid axes
removed: tracer variables retain `yh`/`xh`, zonal-face variables `yh`/`xq`, and
meridional-face variables `yq`/`xh`. The active section bounds were unchanged,
and the original manifests were preserved. Each test's `config-override.json`
records the new configuration path, manifest hashes and exact changes. The
numerical comparisons also passed for these corrected copies.

Two of the 16 Russell groups are unavailable for this OM3 archive: Figure 1
requires atmospheric `tauu`, and Figure 8 requires exact monthly pH, which
cannot be recovered from monthly mean Htotal. These were not substituted with
another dataset or a pH approximation. Reproducing the earlier suite does not
independently validate its scientific methods; the test record retains the
known front-temperature and climatological transport qualifications.

This verifies the supported Russell cases through the SSH backend. It does not
establish compatibility for every native recipe, CM3 execution or an ARE
deployment.
