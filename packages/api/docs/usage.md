# Synora API Studio

## 1. Setup and start

Requirements: Node.js 22.18+, Bruno CLI 3.x, and optionally Chrome/Playwright for PDF. Install the published packages into **your testing project**, not into the test collections.

```sh
npm install -D @synora-test/api @usebruno/cli
npx synora-api doctor --project .
npx synora-api studio --project . --port 7733
```

From the development monorepo, use `npm run studio --workspace @synora-test/api -- --project /path/to/your-project` or invoke the package CLI directly. Open http://127.0.0.1:7733. The Studio binds to loopback and denies unauthorized cross-origin requests. No external service or shared credentials are required.

`doctor` discovers collections and checks the installed Bruno CLI version. If Bruno is unavailable, install CLI 3.x and use the project npm scripts / `npx` so the local binary is on PATH.

## 2. Project structure

```text
your-project/
├── synora.config.json          # Optional branding, not test secrets
├── automation/                 # Canonical collection root
│   └── example/
│       ├── bruno.json           # Metadata, owner, activation
│       ├── collection.bru        # Auth / defaults maintained locally
│       ├── environments/
│       │   └── local.bru         # Local test variables
│       ├── requests/
│       │   └── health.bru        # An HTTP request and assertions
│       └── data/
│           └── iterations.csv    # Optional iteration data
└── test-results/
    ├── history.json              # Local runner state
    ├── <run-id>.json             # Normalized results, redacted metadata
    ├── <run-id>.log              # Safe phase / progress log
    ├── <run-id>.html
    ├── <run-id>.xlsx
    └── allure/<run-id>/          # Allure 3 result files / generated report
```

The alternate `collections/` root is also discovered. A collection directory is identified by its own `bruno.json`. Never nest one Bruno collection inside another. Add private environments, local test data, and `test-results/` to the project ignore list. The runtime package contains no collections, environment values, passwords, or customer data.

## 3. Features and workflow

| Feature | How to use |
| --- | --- |
| Suite discovery | Open Suites. Collections are found under the two project roots. |
| Owners and activation | Update owners in Studio; set `synora.active` in `bruno.json` to disable a suite. |
| Environment | Select a named `.bru` file from the collection's `environments/` directory; no file means Default. |
| Folder selection | Run all requests or one direct child folder. |
| Data | Choose a local CSV or JSON file and optional iteration count. Enable parallel iteration execution when appropriate. |
| Execution | Start an explicit Bruno run; up to five collections run concurrently. Additional launches queue. |
| Live progress | View safe lifecycle logs, request-completed status/timing lines, running/queued state and cancel control. |
| Details | After run completion, view request outcomes, HTTP status, response timing, and failed assertion count. |
| History | Reopen completed runs after restart, download report, rerun or explicitly delete completed history. |
| Reports | HTML, Excel, PDF and Allure 3 reports per run; detail below. |
| MCP authoring | Connect an AI client to inspect collection metadata, draft, validate or write a Bruno request. See [MCP guide](mcp.md). |

### First collection

Create `automation/demo/bruno.json`:

```json
{"version":"1","name":"Demo API","type":"collection","ignore":["node_modules",".git"],"synora":{"owner":["Test owner"],"active":true}}
```

Create a local environment `environments/local.bru` containing your approved test URL. The following is deliberately loopback-only and assumes a test API is already available:

```bru
vars {
  baseUrl: http://127.0.0.1:8080
}
```

Create `health.bru`:

```bru
meta {
  name: Health
  type: http
  seq: 1
}
get {
  url: {{baseUrl}}/health
  body: none
  auth: none
}
assert {
  res.status: eq 200
}
```

Reload Studio, choose **Demo API**, select **local**, review the collection, and click **Run**. Actual requests are dispatched by Bruno CLI; only execute against systems you are authorized to test.

### Execution and security

- TLS verification is on by default; disabling it requires an explicit run-level action and is not carried to a rerun.
- API env-variable overrides are available through the local runner API; values are not retained in run metadata.
- The runner validates collection scope, relative paths, symlinks and hard-linked files. This protects runner file boundaries, not the execution of arbitrary trusted Bruno scripts. Review imported scripts and dependencies before running.
- Raw Bruno CLI results may contain headers, request bodies, responses and secrets. Studio uses a private temporary directory, normalizes the report, removes the temporary raw report on completion, and retains safe structural diagnostics rather than arbitrary CLI output. If a run is interrupted by an external crash, check private temporary `.bruno-*` directories before sharing files.
- Do not share local execution report folders without reviewing content. No remote logs are sent by Studio.

## 4. Reporting

The History and Detail pages expose run-local report links:

| Format | Contents |
| --- | --- |
| HTML | Collection, environment, timestamp, request count and verdicts, duration, assertion diagnostics. |
| Excel | Summary worksheet and filterable Requests worksheet; frozen header. |
| PDF | A4 export from report HTML using local Chrome/Playwright. If unavailable, use HTML → Print / Save as PDF. |
| Allure 3 | Request outcome, HTTP status, response time, assertion steps and sanitized log/evidence attachments. |

Report titles can use reviewed static request metadata when available. Otherwise generic numbered request titles are used. Raw URLs, query values, headers, payloads and arbitrary error strings are deliberately omitted. To troubleshoot a specific request deeply, inspect it in the authorized local Bruno collection.

## 5. Branding and configuration

Example `synora.config.json`:

```json
{"branding":{"productName":"Example Testing","organizationName":"Example","footer":"Internal test tools","accent":"#1769AA","logo":"branding/logo.png"}}
```

The logo must be a project-local PNG, JPEG or WebP; organization branding remains in your project instead of a public package.

## 6. How the package works

```text
packages/api/
├── bin/synora-api.js      # CLI, doctor, loopback server
├── src/
│   ├── server.js         # HTTP endpoints, queue, subprocess lifecycle, history
│   ├── model.js          # Collection discovery, scope guards, Bruno CLI args
│   ├── run.js            # Owner-local programmatic execution and capture hooks
│   └── report.js         # Normalized HTML, Excel and Allure case mapping
├── public/
│   ├── runner.html       # Shared Legacy workbench adapter
│   └── assets/api-legacy.css
├── studio/               # Workspace Studio entry point
├── mcp/
│   ├── package.json       # ESM boundary
│   └── tools.js           # Typed, declarative AI authoring adapter
├── docs/
└── test/                 # Local development tests, excluded from npm package
```

Studio ➜ validated run configuration ➜ Bruno subprocess ➜ temporary JSON ➜ normalized results ➜ HTML/Excel/PDF/Allure. Common branding, Loopback HTTP guards, shared assets, PDF rendering and Allure generation live in `@synora-test/core` and `@synora-test/studio`.

MCP is a separate authoring path: MCP client ➜ shared gateway ➜ API adapter ➜ safe local .bru draft. It does not run Bruno, read secret variables, or access network targets.

## 7. Troubleshooting

- **No collections:** verify project path and `automation/<collection>/bruno.json` or `collections/<collection>/bruno.json`.
- **CLI unavailable:** run `npx synora-api doctor --project .`; verify `bru --version`.
- **Environment not listed:** use a readable `.bru` file in the collection's `environments/` directory; symlinks and hard links are intentionally rejected.
- **Run failed in setup:** inspect collection script and CLI compatibility locally. Do not expose raw request data when filing issues.
- **PDF unavailable:** install local Chrome or Playwright browser and retry; HTML print works without the PDF endpoint.
- **Allure unavailable:** check pinned local dependencies; the original HTML/Excel report remains available.

### Migrating an existing local project

Environment names are unique even when several formats share a basename. Format precedence is JSON, YML, YAML, then BRU; this preserves the established selection order of earlier runners. The API continues to return a canonical project-relative collection ID; collections under automation/ also expose legacyId and legacyRelativePath aliases for callers migrating older suite references. Resolve aliases to the canonical ID before starting a run. Do not accept ambiguous aliases.

Local hosts using the programmatic makeServer entry point may supply a trusted reportAdapter with an async excel(outputPath, normalizedData, context) callback to generate a project-specific workbook. It receives the sanitized normalized report and limited timing, owner and evidence filename metadata only; no request payload or environment secret is passed. If it fails, the standard Excel report is generated. Keep the adapter in the consumer project rather than importing business branding or data into the package.


### Owner-local response and report providers (programmatic only)

An orchestration host can run the same Bruno collection/scope without opening Studio.
For private cross-tool data extraction, a trusted local JavaScript host can explicitly
approve an exact list of collection-relative request files and receive selected
responses in-process. It must not expose this function as an HTTP or MCP endpoint,
load providers from unreviewed project configuration, or let an AI select the
provider or its approved request paths.

```js
const { discoverCollections, runCollection } = require('@synora-test/api');

// Called from the owner-reviewed local host. Only this host owns the context.
const project = '/path/to/test-project';
const collection = discoverCollections(project).find(c => c.relativePath === 'automation/example');
if (!collection) throw new Error('Unknown reviewed collection');
const approved = new Map();
const result = await runCollection({
  project,
  collectionId: collection.id,
  environment: 'local',
  taskFilter: 'requests/item.bru',
}, {
  responseProvider: {
    version: 1,
    requestPaths: ['requests/item.bru'],
    async capture({ requestPath, iteration, body }) {
      // Example contract: extract a reviewed synthetic identifier only.
      if (!Number.isSafeInteger(body?.id)) throw new Error('Missing identifier');
      approved.set(`${requestPath}:${iteration}`, body.id);
    },
  },
  reportAdapter: {
    version: 1,
    async report(normalizedResult) {
      // Optional local metadata-only report template. No raw payload is passed.
      // The host controls its own private report directory.
      console.log('Requests:', normalizedResult.data?.totalRequests ?? 0);
    },
  },
});

// Treat captures as provisional until the entire operation has passed.
if (!result.pass) approved.clear();
// Commit only the approved extracted values to a trusted in-memory context.
```

- `runCollection(input, options?)` returns a normal Promise with
  `{runId, status: 'done' | 'error', pass, exitCode, data?, error?, cancelled?}`.
  `data` is identical to the normalized structural Bruno report, with no
  request/response payloads, headers, raw URLs, arbitrary error strings or
  environment variable values. A completed run with failed assertions has
  `status: 'done'` and `pass: false`; the host must gate downstream work on
  `pass`, not merely on `status`.
- The input uses canonical collection ID, explicit project and environment
  (empty string only for a collection without environments), optional
  `taskFilter`, `dataFilePath`, `iterationCount`, `parallel` and `envVars`.
  Only an owner-reviewed local host may supply those values. TLS verification
  cannot be disabled through this entrypoint.
- The capture provider requires `version: 1`, a non-empty list (maximum 100)
  of unique, exact request paths within the requested run scope, and an async or
  synchronous `capture(event)` function. No wildcard matching or title-based
  identity inference is permitted. Approve only reviewed non-production requests.
  Every selected request must have one unambiguous successful reported response
  per reported iteration; if an explicit iteration count is supplied it must
  match. A failed run or incomplete/ambiguous capture set invokes no capture
  callbacks. The event contains `requestPath`, zero-based `index` and
  `iteration`, static file basename `name`, `method`, `httpStatus`,
  `status: 'pass'` and `body`. Raw response `headers` are omitted unless
  `includeHeaders: true` is explicitly supplied; response headers and bodies
  may contain tokens, cookies or personal data, so approve them carefully.
  Request bodies, request headers, URLs and error strings are never passed.
- Both callbacks are owner-local trusted code, not a sandbox. They receive copies
  and their returned values are ignored. Callback exceptions return a generic
  local execution failure; they cannot override the normalized request verdict
  or leak their error content through the runner. Retain captures provisionally
  and discard them on any failure, cancellation, or failed report adapter.
  An already invoked callback cannot be rolled back or forcibly interrupted;
  keep it bounded and honor cancellation in your host.
- Options `signal: AbortSignal` and `timeoutMs` (100–1,800,000 ms, default 30
  minutes) stop the Bruno subprocess on cancellation/timeout. Cancellation
  does not undo actions that completed in Bruno or in the host callbacks.
- The programmatic runner does not persist public Studio history or run reports.
  It creates a private temporary raw reporter directory, cleans it on completion,
  and returns normalized data to the host. On process crash inspect the local
  temporary directory for residual reports before sharing files. The
  optional `reportAdapter.report(normalizedResult)` receives only a normalized
  copy, and is distinct from the Studio's existing `reportAdapter.excel`.
- Studio HTTP and MCP cannot supply a response provider, request raw fields,
  change capture scope, or receive callback data. A Studio host must not pass a
  raw response provider to `makeServer`. Existing Studio Excel, HTML, JSON,
  PDF and Allure reports and MCP stay normalized.

The provider is an integration boundary for trusted, local consumer code; the
public package does not include any private project hooks, raw credentials,
account catalog, or business-specific report templates.
