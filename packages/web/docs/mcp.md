# Web MCP: AI-assisted script authoring

Synora Web includes a local authoring adapter for the shared Synora MCP server. It creates the same YAML that the Playwright runner and Web Studio consume. **The default authoring mode does not browse, log in, run tests, or read credentials.** The opt-in Test & Record mode below can verify static, operator-approved loopback fixtures with an isolated Chromium browser. Use the existing recorder for interactive live testing.

## 1. Start the server

Install Synora Web and the shared MCP gateway in your consumer project. Use an absolute canonical project directory (the directory containing `flows/`).

```sh
npx synora-mcp --project /absolute/path/to/web-project --tool web
# Explicitly allow writing YAML:
npx synora-mcp --project /absolute/path/to/web-project --tool web --allow-write
```

For a compatible stdio MCP client, configure:

```json
{
  "mcpServers": {
    "synora-web": {
      "command": "npx",
      "args": [
        "--no-install",
        "synora-mcp",
        "--project", "/absolute/path/to/web-project",
        "--tool", "web",
        "--allow-write"
      ]
    }
  }
}
```

Remove `--allow-write` to use the default read-only mode. The project must exist; the adapter creates missing `flows/` directories only when an authorized write is requested. Use the client-specific configuration path for your MCP client.

## 2. Tools and flow

| MCP tool | Inputs | Result |
| --- | --- | --- |
| `web_list_scripts` | Empty object | Relative flow/suite paths, type, SHA-256; no file content |
| `web_validate_flow` | `name`, `steps[]` | YAML preview, step/assertion counts |
| `web_write_flow` | Validation inputs + `path` | Saves under `flows/`; returns path and SHA-256 |
| `web_validate_suite` | `path`, `name`, optional `browser`, `groups[]` | YAML preview, group/flow counts |
| `web_write_suite` | Suite inputs | Saves under `flows/suites/`; returns path and SHA-256 |

Recommended prompt:

> Create a Web flow for searching a synthetic product catalog, opening /search, clicking Search, and checking the result text. Validate it first. Write to catalog/search.yml, then create a suite at suites/catalog/smoke.yml containing that flow. Do not run tests.

A flow request:

```json
{
  "name": "Search synthetic catalog",
  "steps": [
    { "openLink": "/search" },
    { "tapOn": { "role": "button", "name": "Search" } },
    { "assertVisible": "Results" }
  ]
}
```

Use the same arguments with `web_write_flow`, adding `"path": "catalog/search.yml"`. The adapter validates by round-tripping the generated YAML through the runner's parser. At least one assertion is required.

Suite request:

```json
{
  "path": "suites/catalog/smoke.yml",
  "name": "Catalog smoke",
  "browser": "chromium",
  "groups": [
    { "name": "Search", "parallel": 1, "flows": ["catalog/search.yml"] }
  ]
}
```

The adapter resolves each existing flow and writes the relative paths the suite parser expects. A suite group may contain between 1 and 100 flow paths with a parallelism between 1 and 4.

## 3. Authoring syntax

Each step is one JSON property. Supported commands:

- Navigation: `openLink` (root-relative URL only).
- Browser interaction: `tapOn`, `doubleTapOn`, `inputText`, `clearText`, `pressKey`, `scroll`, `hover`, `check`, `uncheck`.
- Waits: `wait` (0–10000 ms), `waitForVisible`, `waitForHidden`, `waitForLoadState`.
- Assertions: `assertVisible`, `assertNotVisible`, `assertText`, `assertTitle`, `assertUrl`.

Locators use exact visible text as a string, or one of `id`, `text`, `label`, `placeholder`, `role`, `css`, `xpath`. Role locators can include a name. Role/CSS/XPath locators can include `nth` (zero-based).

The MCP subset intentionally excludes JS helpers, JS evaluation, arbitrary variables, raw URLs, API execution, file uploads, screenshots written to arbitrary paths, raw YAML, and dynamic configuration. Those are not safe to generate autonomously; trusted owners may extend reviewed YAML manually with the supported runner features in [usage.md](usage.md). Input values should be synthetic. Never provide secrets to the MCP client or paste them into YAML.

To update a file, first call `web_list_scripts`, then use `"overwrite": true` and `"expectedSha256": "<current SHA-256>"` in the relevant write tool. A missing or changed file is rejected. Paths are scoped to the selected project's `flows/`; absolute, traversal, hidden, local-only, temporary, symbolic-link, hardlinked or oversized files are rejected. Existing contents are never returned by these tools.

## 4. Review and execute manually

AI-generated scripts are proposals: review selectors and expected values against your test plan, inspect all linked flows, and choose an approved non-production test environment.

```sh
# Supply the test origin at execution time, not in MCP.
npx synora-web suite flows/suites/catalog/smoke.yml --base-url http://127.0.0.1:8080

# Or start Studio, select the suite and enter Base URL before running.
npx synora-web studio --project .
```

No test is launched by the default MCP authoring adapter. This does not replace deployment approval or data-change review.

## 5. Record real browser actions

For live browser inspection use the Web Studio Recorder, or the existing CLI. Open an explicitly approved test origin and review generated YAML before saving or sharing.

```sh
npx synora-web codegen --output flows/catalog/recorded.yml http://127.0.0.1:8080
```

Avoid recording login credentials or confidential pages. Screenshots, traces, step logs and report artifacts can include sensitive information; keep them local and exclude them from release files. MCP cannot read these artifacts.


## 6. AI Test & Record: isolated read-only Web trial

This is a separate, opt-in MCP mode. The operator (not the AI) must create a
private local policy outside the published framework. The Web engine policy
under `engines.web` accepts exactly these fields:

```json
{
  "enabled": true,
  "origin": "http://127.0.0.1:8080",
  "paths": ["/health", "/catalog"],
  "timeoutMs": 5000
}
```

Use a literal loopback HTTP origin (`127.0.0.1` or `[::1]`) with an explicit port.
Never approve a proxy to a live, authenticated or production service. Only
approve static synthetic fixtures that you own, with no credentials or user
data and no side effects on GET; a GET can still mutate a server if its
implementation is unsafe. Paths must be exact canonical paths without queries,
fragments, encoding or dot segments. At most 30 paths and a 1–10 second per-step
timeout are allowed. The MCP client cannot provide a target URL or edit policy.

Launch the shared gateway (see its Test & Record guide for the complete policy
document format):

```sh
npx synora-mcp --project /absolute/path/to/web-project --tool web   --test-record --policy /absolute/path/to/synora.ai.local.json
```

Submit `web_trial_draft` with `{ "draft": ... }`, using the same shape as
`web_write_flow`. For example:

```json
{
  "draft": {
    "path": "catalog/health.yml",
    "name": "Static synthetic catalog",
    "steps": [
      {"openLink": "/health"},
      {"assertTitle": "Catalog fixture"},
      {"assertVisible": "Ready"}
    ]
  }
}
```

A bounded direct unauthenticated GET fetches the approved HTML fixture. The
adapter fulfills only the explicit navigation from those bytes using real
Playwright Chromium, in a fresh isolated context; browser HTTP and WebSocket
networking is denied (routing, restrictive CSP and deny-all proxy), JS and service
workers are disabled, and no downloads, cookies from fixture headers, persistent
sessions or reports are kept. No redirects, HTML over 256 KiB, or non-HTML
responses are accepted. One trial accepts at most 30 steps and eight navigations,
with a 30-second execution budget. Visibility, text, title and URL assertions
use the regular runner command semantics. Permitted waits are bounded; clicks,
text input, keypresses, form submissions, arbitrary JS and other interactions are
blocked in preflight before any request.

A verdict of `PASS` with `verification: "isolated-runtime"` means the static
fixture assertions actually passed in Chromium. It does **not** verify interactive
JS applications, dynamic API responses, live authenticated sites or production.
A mismatch returns `FAIL`, while unsupported or unauthorized actions return
`BLOCKED`. Results include only reason codes and step/request counts, no raw page
content, credential or HTML. Only after PASS may a new file be committed using
`web_commit_trial` and its unchanged `trialId`. Direct write tools are disabled
in this mode, and overwrites and suite trials are not supported. This is a
controlled static Web trial, not a sandbox for arbitrary hostile applications.
For full interactive Web E2E on an approved test environment, use Web Recorder
or reviewed normal runner execution.

## 7. Full Access: native Web Studio execution

Full Access is a **different, explicitly authorized mode** from the static
read-only trial. It bridges the shared MCP gateway to an already-running
local Web Studio for the exact same project. It runs real native Playwright
suites; clicks, input, form submission and other normal interactions can
change data in the approved test application. Do not enable it on a live or
production project. Use an isolated test account and target, review the suite
and all dependencies, and obtain the operator's environment approval.

Start the local Studio for the selected project:

```sh
SYNORA_AI_FULL_POLICY=/absolute/private/synora.ai.local.json   npx synora-web studio --project /absolute/path/to/web-project --port 7734
```

In the operator-owned private Full Access policy (consult the shared gateway
Full Access guide for the complete policy and startup syntax), the Web engine
configuration is:

```json
{
  "enabled": true,
  "studioOrigin": "http://127.0.0.1:7734",
  "environment": "qa",
  "baseUrl": "http://127.0.0.1:8080",
  "aiToken": "<operator-generated 64 hex characters>"
}
```

Use the shared gateway with the same private policy file and `--mode full-access`:
```sh
npx synora-mcp --project /absolute/path/to/web-project --tool web   --mode full-access --policy /absolute/private/synora.ai.local.json
```
The gateway sends the local policy token to the dedicated Studio routes, which
are disabled without the matching operator policy and token. Keep that file
private and do not paste the token into an AI prompt.
The Studio origin must be an explicit literal localhost origin. The approved
test base URL is mandatory, exact and fixed at runtime; HTTPS or literal
loopback HTTP are accepted, with no credentials, query or fragment. The MCP
client cannot override environment, base URL, data content, TLS, or browser
profiles. Set the suite's metadata to the one exact approved environment, for
example `env: [qa]`; inferred or multiple environment tags are rejected.
The suite must use explicit local flow filenames (not expanded directories)
and may reference approved project-local suite data. Suite and direct flow/data
content are checked before queueing and again before launch to reject changes.
Insecure TLS, executable suite pre-steps and persistent browser profiles are
not supported by this bridge.

This is the trusted native runner, **not a network, OS or database sandbox**.
A fixed `--base-url` controls the runner's `BASE_URL` value, but a reviewed
native flow's absolute URLs, scripts, local data variables and app code can
still access other destinations. The operator must restrict network
access and credentials of the isolated test project itself. To run a static
synthetic fixture with a strict browser network-deny boundary, use Test & Record
instead.

| Tool | Behavior |
| --- | --- |
| `web_full_list` | List eligible reviewed project suite IDs in the approved environment; no source content |
| `web_full_run` | Submit an eligible suite ID, optionally browser and bounded timeout (1–60 seconds); target is fixed by policy |
| `web_full_status` | Poll a run created in this MCP session; queued/running/done/error and aggregate counts only |
| `web_full_cancel` | Request cancellation of this session's run; cancellation is not data rollback |

The shared gateway verifies the localhost Studio's engine and canonical
project fingerprint. The bridge returns no raw logs, test payloads, screenshots,
file paths, credentials or page data. Normal private Studio reports remain
available locally to the operator; do not publish or commit them. Full run
results have `outcome`: `PENDING`, `PASS`, `FAIL`, or `CANCELLED`; a successful
exit without a nonempty test summary is not counted as a verified PASS.

Full Access does not automatically save generated flows. The shared gateway
separately governs authoring and approval. No unattended retry or cleanup is
implied by a failed native run; changes already made by the suite remain.
