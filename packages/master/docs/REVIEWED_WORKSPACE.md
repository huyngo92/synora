# Reviewed local workspace

For a private consumer that wants an immutable execution catalog rather than a
general-purpose editable Studio, create a separate project with `scenarios/`,
`synora.master.json` and a trusted owner entrypoint. Keep the project and the
review manifest owner-controlled. Do not store secrets in YAML or the manifest.
The package does not authenticate other processes running under the same local
account. The Studio binds loopback, not a shared network interface.

Opt in by adding this manifest field (substitute the SHA-256 of the reviewed
saved UTF-8 bytes; do not compute approval from submitted content at runtime):

```json
{
  "reviewedExecution": {
    "version": 1,
    "scenarios": {
      "sample.yml": {
        "sha256": "<64 lowercase hex characters>",
        "selections": [["stepA"]]
      }
    }
  }
}
```

The default run executes all enabled steps. Optional partial selections must
match one of the exact reviewed sets. A missing, unknown, duplicate, empty or
disabled selected step is rejected before dispatch. No-op/all-skipped runs never
pass. A reviewed run requires all selected steps to pass. The native reviewed
runner supports bounded literal `set` and `wait` fixtures only. It rejects
runtime overrides, retries, output extraction, templates, conditions, webhooks
and external tool adapters; use trusted providers for private workflow steps.
The normal unreviewed package remains an editable standalone runner with
explicitly configured endpoints and its normalized child contracts.

Start a native reviewed Studio with the existing CLI:

```sh
synora-master studio --project /absolute/project
synora-master plan sample.yml --project /absolute/project
synora-master run sample.yml --project /absolute/project --only stepA
```

Or use the package SDK with owner-controlled functions:

```js
const {startMasterStudio, planMasterFile, runMasterFile} = require('@synora-test/master');
const options = {
  project: '/absolute/project',
  providers: {
    readFixture: {version:1, tool:'api', execute:()=>({pass:true,capture:{value:'fixture'}})}
  }
};
// In one dedicated Node process:
startMasterStudio({...options,port:7736});
// Alternatively, in a separate CLI process:
// const plan = planMasterFile({...options,file:'graph.yml'});
// const run = await runMasterFile({...options,file:'graph.yml'}).done;
```

For a named-provider scenario add `providerReview` to the exact file entry.
Its shape is the same as the programmatic provider review: version 1, canonical
absolute project directory, `scenarioSha256` from `providerScenarioDigest`
(over the complete parsed provider scenario), and exact step-to-provider/tool/
capture mappings. Both the saved file digest and semantic digest are required.
Provider graph execution requires the entire enabled graph; the standalone CLI
without trusted callbacks rejects named-provider runs. Callbacks are registered
as functions by the owner entrypoint. Neither YAML nor HTTP accepts module
paths, callback registration or runtime input overrides. Use the existing
direct `runWithProviders` API if private ephemeral runtime inputs are required.

Reviewed Studio is read-only for configuration and scenario files; the run
and plan requests take the exact saved file name, optional reviewed selection
and no nonempty var/tool overrides. AI launch, scheduled execution, child tools,
scenario mutation and history deletion are denied. The local Studio retains
run status, cancellation, history, HTML, PDF and Allure. History shows reviewed
records only; older history files are not removed. Each new record has engine,
scenario digest, selection and review provenance. Named-provider records contain
only sanitized metadata with no captured data, raw inputs or callback errors;
native reviewed fixture text is visible in normal report output. Use a new
reviewed project directory rather than sharing a legacy workspace.

Review manifest changes require a fresh process. Saved scenario bytes are
rechecked when preparing and launching a queued run. Register a replacement
callback only in a new owner process after reviewing its implementation.
Callbacks are trusted host code, not a sandbox; they must honor cancellation,
avoid logging sensitive values and clean up external resources themselves.
