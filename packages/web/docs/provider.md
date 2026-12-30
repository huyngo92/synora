# Owner-local Web context provider

Use this optional **programmatic-only** entrypoint when a trusted orchestration process needs a captured Web value for its next step. Existing CLI, Studio, MCP and AI modes do not create or invoke a provider. The provider handle is bound to its creating process and cannot be serialized to configuration.

Review the exact YAML flow and its effects first, then independently calculate the SHA-256 digest of the reviewed file. Store review records and callback code in your own project; never put credentials, captured business data or session state in the package.

```js
const fs = require('node:fs');
const { createWebProvider, runTrustedFlow } = require('@synora-test/web');

const projectDir = fs.realpathSync(process.cwd());
const flowPath = 'flows/reviewed.yml';
// Paste the previously recorded, reviewed digest here. Never compute it
// automatically at execution time, which would silently approve changes.
const approvedDigest = '<64 lowercase hex characters from review>';

const context = new Map();
const provider = createWebProvider({
  projectDir,
  flows: [{
    path: flowPath,
    sha256: approvedDigest,
    inputPaths: ['baseUrl'],
    capturePaths: ['fixture.id'],
  }],
  // Optional trusted authentication/setup hook. No YAML module loading.
  // beforeFlow: async ({ page, context, signal }) => { ... },
  onCapture: ({ values }) => {
    context.set('fixture.id', values['fixture.id']);
  },
});

async function main() {
  const result = await runTrustedFlow(projectDir, flowPath, {
    provider,
    initialVars: { baseUrl: 'http://127.0.0.1:8080' },
    timeout: 10000,
    totalTimeout: 60000,
  });
  if (result.status !== 'passed') throw new Error('Web stage failed');
  // Next approved stage consumes context.get('fixture.id') in memory.
  // Persist only the normalized result if a public report is needed.
}
```

The reviewed YAML can contain normal browser and API commands and capture a field:

```yaml
appId: browser
name: Synthetic local fixture
---
- openLink: "${baseUrl}/fixture"
- capture:
    fixture.id:
      css: "#fixture-id"
- assertVisible: Fixture ready
```

## Contract and boundaries

- Each scope has an exact, project-relative YAML path, a reviewed SHA-256, and a list of approved input/capture dot-paths. Only explicit programmatic inputs are available, not ambient process environment or flow data files. No implicit import of project plugins, types, scripts or configuration.
- The browser uses a fresh ephemeral context, verified TLS and no persistent browser profile. Optional `beforeFlow({ flowPath, page, context, signal })` is trusted owner code to establish the session through whatever mechanism that owner has reviewed and authorized. It is not a generic MFA workaround. The caller owns the security of its callbacks.
- On successful flow/assertions and browser cleanup, `onCapture({flowPath, values, signal})` receives detached, size-bounded JSON values at exactly the approved captured paths. Capture paths that were not actually produced fail the run. A failed/cancelled browser flow emits no capture. Once the trusted callback starts, it may already have received values even if the callback itself fails or is cancelled. Do not persist raw values in public reports.
- The return object contains only `status` (`passed`, `failed`, or `aborted`), `durationMs`, normalized per-step `index/cmd/status/durationMs` and optional safe `failureCategory`. Private mode writes no logs containing inputs/captures, no screenshots, traces, debug pause files, history or report files. Ambient Node/Playwright debug modes are rejected rather than allowing raw driver logs. Invalid review or provider scopes throw a static configuration error; callback failures are non-passing with no raw exception in the result.
- To keep this initial private path auditable, `runIf` (host JS evaluation), `call` (file/module loading), `setInputFiles`, and `assertScreenshot` are not supported. Use an explicitly reviewed callback or split into reviewed flows instead. The ordinary local CLI/Studio retains its existing commands and local evidence workflow.
- A reviewed flow may make real browser/API requests and perform writes to its target. A content digest is integrity, not a network sandbox or permission to execute unreviewed operations. Review endpoints and permitted inputs, use test environments, and keep secrets outside the public repo. Callbacks must honor the signal and avoid logging or persisting private context. Use an owner-local trusted process, never a serialized HTTP/MCP request.
