# Trusted project-local providers

Use the programmatic Master API when a project needs private child adapters,
in-memory raw response/row mappings or a reviewed lifecycle callback. These are
explicit capabilities of an owner-controlled Node.js process, not plugins loaded
from a scenario or server request. The normal CLI, default Studio, scheduled runner and MCP tools **cannot invoke named providers**. An owner-controlled reviewed Studio or SDK file runner can register explicit callbacks; see [Reviewed local workspace](REVIEWED_WORKSPACE.md). Normalized child contracts and native shell denial remain unchanged.

## Review and run

1. Keep your scenario and provider implementation in the private project.
   Scenario steps specify the tool and provider identifier; provider identifiers
   are names, never executable paths.
2. Review the complete scenario, freeze its canonical SHA-256 with
   `providerScenarioDigest`, and store the digest in a separately controlled
   approval configuration. Bind each step ID to its exact provider name, tool,
   and explicit capture selectors. Bind the review to the canonical project path
   (`fs.realpathSync`). Review rules are trusted local configuration, not
   user-submitted YAML/HTTP/MCP data. Do not automatically reapprove modified
   scenarios at runtime.
3. Provide the callback functions in your own trusted Node.js entry point. The
   SDK does not import a provider by name or path. Call `buildProviderPlan` for a
   metadata-only check, then `runWithProviders`. Every provider, binding,
   dependency and runtime input key is validated before the first callback.
4. Only the designated, successful capture values are stored in a private
   in-memory context. Subsequent providers see only the inputs requested by
   the reviewed scenario. The returned run and emitted snapshots never contain
   captures, input data, raw child logs or provider exception text.

Minimal synthetic fixture (no network or real shell invocation):

```js
const fs = require('node:fs');
const {
  providerScenarioDigest, buildProviderPlan, runWithProviders,
  renderProviderReport, providerAllureCases
} = require('@synora-test/master');

async function main() {
  const project = fs.realpathSync(process.cwd());
  const scenario = {
    name: 'Synthetic API to DB',
    steps: [
      {id:'read', tool:'api', provider:'readFixture'},
      {id:'check', tool:'database', provider:'verifyFixture',
       with:{key:'${vars.fixtureKey}'}}
    ]
  };

  // Demonstration: digest a constant scenario reviewed alongside the code.
  // For mutable files, pin the previously reviewed value in a separate trusted
  // approval manifest rather than regenerating it from the submitted scenario.
  const review = {
    version: 1,
    project,
    scenarioSha256: providerScenarioDigest(scenario),
    steps: {
      read: {tool:'api', provider:'readFixture',
             captures:{fixtureKey:'response.body.key'}},
      check: {tool:'database', provider:'verifyFixture'}
    }
  };

  const providers = {
    readFixture: {
      version: 1, tool:'api',
      execute: async ({signal}) => {
        if (signal.aborted) return {pass:false};
        return {pass:true, capture:{response:{body:{key:'fixture-123'}}}};
      }
    },
    verifyFixture: {
      version: 1, tool:'database',
      execute: async ({inputs, signal}) => ({
        pass: !signal.aborted && inputs.key === 'fixture-123'
      })
    }
  };

  const options = {project, scenario, review, providers};
  const plan = buildProviderPlan(options); // metadata, no callback invoked
  const run = await runWithProviders(options);
  const html = renderProviderReport(run);
  const cases = providerAllureCases(run); // Allure-compatible metadata
  console.log(run.state, plan.steps.length, cases.length);
  // Persist only run/html/cases if needed; no files are written by default.
}

main().catch(() => { process.exitCode = 1; });
```

Use `runtimeInputs` on the options object for owner-supplied, ephemeral values.
The review's `runtimeInputs: ['keyName']` must include every runtime override
name. Initial scenario `vars` are literal JSON. Input templates support
`${vars.name}`, `${steps.stepId.captureName}`, nested dot/array selectors and
`${run.id}`. Direct environment references, implicit variable names,
unreviewed/forward references, duplicate capture names, old raw `outputs`
rules and provider retries are deliberately rejected. Translate legacy extraction
rules into the exact `captures` paths of the review. JSON-compatible plain
values only; no reserved properties, getters or cyclic/repeated object graphs.
Limits: 100 steps, 1 MiB per validated data graph, depth 20.

## Bridging other packages

The callback receives the canonical `project`, original reviewed `stepId`,
resolved `inputs` and an `AbortSignal`. It may call an approved child package
entry point. A child response/row sink can retain the required response or rows
inside the trusted callback closure, then return `{pass, capture}` for the
reviewed paths. Return a false verdict on child failure; do not publish partially
captured results. Master never forwards raw response/rows to a Studio endpoint.
There is no hard dependency on a child SDK, callback implementation or shell interpreter. A `tool:'shell'` provider is a **named trusted function**
only; `with.command` cannot execute itself. The default YAML/HTTP runner
continues to reject shell and provider steps.

Every step has a reviewed timeout from 1 to 600 seconds (default 60). Providers
must honor the signal and release their resources/roll back incomplete work in
their own finally blocks. Master never retries provider callbacks. On timeout
or cancellation Master aborts the signal, stops subsequent work, records
completion as unconfirmed and never commits late captures. JavaScript
callbacks cannot be forcibly stopped; a trusted callback that ignores the
signal may continue its own work. No later cleanup callback is dispatched after
such an uncertain timeout. Use cooperative providers and keep external
transaction/resource cleanup inside the provider.

A normally returned provider failure stops the scenario by default.
`stopOnFailure:false` / `continueOnError:true` work for known completed
failures, but a missing required input still prevents its dependent callback.
Captured output becomes available atomically only when all reviewed selectors
exist. Results never contain the private context: even for a passed step,
`outputs`, `context` and `data` in the public record are empty. Provider
callbacks and their own logging are trusted host code; the framework does not
sandbox them.
