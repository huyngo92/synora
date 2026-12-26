# Mobile AI authoring

There are two separate MCP modes. The common gateway is for safe offline source authoring. The Mobile-specific MCP is an explicitly opted-in live recorder for synthetic devices. Do not confuse offline validation with a device test result.

## 1. Common offline authoring gateway

Install the workspace packages or, once released, install the matching scoped packages in your project. Pass the consumer project root:

```sh
npx synora-mcp --project . --tool mobile
npx synora-mcp --project . --tool mobile --allow-write
```

The default is read-only. Launch with `--allow-write` only for an intentional authoring session. Configure your MCP client with the absolute installed binary path and absolute project directory where possible, for example:

```json
{
  "mcpServers": {
    "synora-mobile-author": {
      "command": "npx",
      "args": ["--no-install", "synora-mcp", "--project", "/absolute/consumer/project", "--tool", "mobile", "--allow-write"]
    }
  }
}
```

Use the client-specific MCP registration mechanism. With writes enabled, available tools are:

| Tool | Purpose |
| --- | --- |
| `mobile_list_artifacts` | List public flow and environment-suite paths, without returning source or credentials |
| `mobile_validate_yaml` | Validate proposed YAML, nested flow references, schema, environment folder and manual mappings |
| `mobile_describe_artifact` | Validate a stored public YAML and return non-sensitive metadata/counts, plus exact SHA-256 |
| `mobile_save_yaml` | Create validated YAML; explicit overwrite requires the exact existing SHA-256 |

Example validation input:

```json
{
  "file": "flows/example.yml",
  "yaml": "version: 1\nid: example\nname: Example\n---\n- assertVisible:\n    ref: example.label\n"
}
```

Ordinary authoring mode cannot inspect local selectors, profiles, data, credentials, account catalogs or environment variables; it cannot launch Appium, execute any device action or publish a recorded live session. Controlled Test & Record has a separate opt-in observation-only policy (section 3). Static YAML validation verifies schema and graph, not locator existence, device state, or the content of a manual workbook. Use the CLI validation and human review before execution.

To update a file, inspect it and supply its SHA-256 along with `overwrite:true` and the replacement YAML. A stale digest or an existing file without explicit overwrite is denied. Hidden, private, secret, authentication, backup and symlink paths are denied. Only ordinary non-sensitive variable references are accepted for text input/data in gateway-created flows. Local human-maintained flows may use project secret references, but the generic gateway cannot author those. The gateway rejects registered scripts/helpers and project-specific account/authentication profiles. Only explicitly review-approved local plugins can execute through the ordinary CLI, never AI/MCP replay.

## 2. Live device recorder MCP

This is an independent process, intentionally separate from the offline authoring gateway:

```sh
npx synora-mobile mcp --project .
```

Prerequisites: configure a dedicated non-production synthetic app/device profile, supported Appium driver, unique driver port, and `allowAiAutomation: true` in that approved profile. Only use `--env synthetic` with Mobile CLI; the MCP client passes `env: "synthetic"` in its corresponding tool call. Live inspection requires both `allowEvidence: true` and `allowAiEvidence: true` on the same approved synthetic profile. Leave these disabled in normal business-test profiles.

Workflow:

1. `list_devices`: inspect profile names/platform and opt-in state; no device serials or app identifiers.
2. `start_session`: acquire one exclusive session using the approved profile and synthetic environment.
3. `inspect_screen`: inspect static approved visible catalog references; no raw screenshot, hierarchy dump, or private screen data.
4. `perform_step`: execute one typed action. Interactive input must refer to a non-sensitive variable, not a literal secret. Helpers and nested flows are not interactive actions.
5. `draft_flow`: obtain YAML for successful steps and a review digest.
6. `save_flow`: stage a draft with its digest in local review storage. Staging is **not** publishing or execution.
7. `end_session`: release the Appium session and device lease. Failed cleanup preserves the lease for explicit recovery.

Human review/promotion commands:

```sh
npx synora-mobile review-ai example.yml --project .
npx synora-mobile approve-ai example.yml --digest <review-digest> --project .
```

Create the intended local `flows/record/` directory before staging. Promotion uses exclusive creation and a digest that binds destination plus exact YAML. The AI cannot promote its own recording. `validate_flow` validates existing YAML, and `run_flow` can replay only on a configured, explicitly opted-in synthetic profile. Replay disables evidence and secret resolution; project plugins are denied.

If you need to record authentication/PIN/SSO, keep it a human-controlled project operation outside AI recording and never expose credentials or one-time codes. Synthetic AI sessions are not for real accounts, production apps, or privileged environment/device access.

## 3. AI Test & Record

Use the shared gateway's controlled trial mode. Only a human operator supplies
the local policy file. Keep it private and do not give the AI write access to
it. There are two controlled modes: isolated simulation and opt-in read-only Android visibility observation. In simulation, the `synora.ai.local.json` file contains an `engines.mobile` section:

```json
{
  "enabled": true,
  "mode": "synthetic",
  "platform": "android",
  "timeoutMs": 500,
  "maxSteps": 10,
  "elements": [
    { "accessibilityId": "demo-label", "visible": true, "text": "Hello" },
    { "accessibilityId": "demo-dialog", "visible": false }
  ]
}
```

This is the **engine policy object** nested under `engines.mobile` (see the
shared gateway guide for the policy-file envelope). Every simulation field is checked:
only `enabled:true`, `mode:"synthetic"`, Android/iOS, up to 100 synthetic
fixture elements, `maxSteps:1..20` and `timeoutMs:100..1000` are accepted;
unknown keys are refused. Accessibility IDs must be simple literal names
(1–100 characters); optional synthetic text is limited to 120 characters.
Keep all fixtures fictional; never supply credentials, device identifiers,
customer data, or a connection URL.

Connect the MCP client to:

```sh
npx --no-install synora-mcp --project /absolute/consumer/project --tool mobile --test-record --policy /absolute/synora.ai.local.json
```

Then use `mobile_trial_draft` with the same draft shape as `mobile_save_yaml`:

```json
{
  "draft": {
    "file": "flows/example.yml",
    "yaml": "version: 1\nid: example\nname: Demo screen\n---\n- assertVisible:\n    accessibilityId: demo-label\n- assertText:\n    target:\n      accessibilityId: demo-label\n    text: Hello\n- assertNotVisible:\n    accessibilityId: demo-dialog\n"
  }
}
```

The trial validates the proposed YAML with the ordinary authoring validator
and executes the actual Mobile runner's assertion commands using only an
immutable, in-memory synthetic driver. It supports literal accessibility ID
selectors and `assertVisible`, `assertNotVisible`, `assertText`, and bounded
`waitFor`. Each ID must appear in the operator-approved fixture; a hidden
expectation uses an explicit hidden fixture entry. Multiple visible matches
fail the normal uniqueness check. No profile, appium connection, device,
selector catalog, project data, environment credential, screenshot,
network call, official script file, or report is accessed or produced.
Unsupported commands/configurations, suites, nested flows, dynamic variables,
helpers, app launch/reset/stop, tap/input/swipe, and evidence operations are
blocked before trial execution.

The outcome is `PASS`, `FAIL`, or `BLOCKED`, with bounded counts and a reason
code. Every outcome is explicitly tagged `verification:"simulated"` and
`liveConnection:false`; no fixture text or selectors are returned. A passing
synthetic check is not a physical device acceptance test, so the gateway
issues no commit proof and cannot auto-promote that draft. The operator may
review it in ordinary authoring mode and decide whether to save separately.
For interaction-based device acceptance, use the separate live Recorder workflow
above and human-controlled review/replay.

### Optional Android visibility observation

An operator may explicitly authorize observation of an **already open** Appium
session on a dedicated, isolated synthetic-test Android app/device. Establish the
session yourself (outside this gateway), stop concurrent automation, set the
existing session's implicit element wait to zero or a very short value manually,
and check the exact current package and activity before supplying the private
policy. The adapter does not change session settings. A client HTTP timeout
cannot guarantee that an already issued find query has stopped on the Appium
server; wait for any outstanding read-only query to settle before reusing the
session.
Do not use a real account, production, credential screen, or mixed-use device.
This is the alternative `engines.mobile` policy object:

```json
{
  "enabled": true,
  "mode": "observe-only",
  "platform": "android",
  "operatorApprovedSyntheticSession": true,
  "origin": "http://127.0.0.1:4723",
  "sessionId": "REPLACE_EXISTING_OPERATOR_SESSION",
  "packageId": "example.synthetic.demo",
  "activity": ".DemoActivity",
  "accessibilityIds": ["demo-label", "demo-dialog"],
  "maxSteps": 3,
  "timeoutMs": 500
}
```

The origin must be a literal IPv4 loopback HTTP URL with an explicit port
1024–65535 (no DNS, reverse proxy, URL prefix, redirect, authentication or custom
headers). The configured session ID and package/activity are consumed only by
the adapter and never returned to the AI. Up to 50 exact, static accessibility
IDs can be allowlisted. The supported draft commands are **only**
`assertVisible` and `assertNotVisible`; all other commands, suites and dynamic
selectors are blocked before the first connection. Use 1–5 steps and a 100–1000
ms per-request timeout. The adapter also caps each visibility assertion,
overall trial time (12 seconds), HTTP request count (80), HTTP response size
(32 KiB) and match count (5).

The fixed wire operations are GET current package/activity, POST W3C find
elements with accessibility ID, and GET element displayed. The W3C find
operation uses POST as a read query; no device interactions or writes are sent.
The adapter verifies the exact package and activity before and after every
element/display query and after each assertion. A mismatch, malformed response,
timeout, too many matches, expired session or unapproved selector cannot yield
a verified PASS. The normal runner rejects ambiguous visible matches. Raw
element IDs, app/session IDs, labels, source/hierarchy, screenshots and response
bodies are never exposed. There is no session creation/deletion, app launch,
reset, stop, tap, swipe, text/evidence capture, credential/profile access or app
data modification; the operator retains session ownership and closes the
session when appropriate.

A successful observation returns `verification:"live-readonly"`. Where the
shared gateway issues a trial proof, that proof applies only to the exact
visibility-assertion draft tested against the operator-approved session; it does
not certify a complete business flow or allow new interactions. An assertion
failure or rejection cannot be committed. Unlike simulation, this mode connects
to the configured loopback endpoint; the operator must ensure it really belongs
to the dedicated synthetic Appium session and is not a proxy or fake service.
The package tests use a local mocked Appium HTTP endpoint, **not a physical
device**. App state can change between calls and package/activity alone is not
proof of screen-level isolation, which is why a dedicated synthetic app/session
and absence of concurrent use are mandatory. iOS observe-only is blocked because
a comparable app-identity check is not implemented safely. For real interactive
Android/iOS flows, use the explicit Recorder session with human review.

## 4. Full Access (operator-approved native execution)

Full Access is intentionally different from observation-only Test & Record.
It can run a published flow or suite through the actual Mobile Studio native
runner, including app launch, taps, input, helpers and other interactions
already configured by the project. **These actions can create, update or
remove data in the selected test environment**. Only enable this for approved
isolated/non-production projects, configured test accounts and devices. Do not
use it to bypass normal authentication or any unsupported project-specific
login/account mechanism. Full Access has no automatic PASS-before-save
requirement; use Approved / Test & Record for that behavior.

Create a private, operator-owned absolute `*.local.json` policy file (mode
0600, outside Git; the operator must retain write control). Example envelope
for one standalone Mobile project:

```json
{
  "version": 1,
  "projectRoot": "/absolute/consumer/mobile",
  "environment": "synthetic",
  "approvedTestEnvironment": true,
  "fullAccessApproved": true,
  "allConfiguredTargetsAreTest": true,
  "maxRuns": 20,
  "engines": {
    "mobile": {
      "enabled": true,
      "studioOrigin": "http://127.0.0.1:7737",
      "environment": "synthetic",
      "devices": ["demo-android", "demo-ios"],
      "aiToken": "REPLACE_WITH_PRIVATE_64_HEX_TOKEN"
    }
  }
}
```

The real token must be a cryptographically random 32-byte hexadecimal value,
kept only in the operator's private policy. The placeholder is not valid.
Never disclose the token through chat, AI tool arguments, logs or a committed
file. In a combined project, use the canonical combined project root and the
Mobile child project's matching Studio port. The global flags and test
classification are mandatory; the named engine environment must exist in
Mobile local environment config. `devices` is the exact bounded allowlist;
the alternative `allowAllDevices:true` is an explicit operator attestation
that **every** configured Mobile profile is a dedicated test device. Do not
supply both. Placeholder profiles are always excluded. Each run still requires
explicit device(s); suites must be active, not archived, and declare the exact
operator environment and all selected devices. Flow/suite artifacts must be
published regular in-project YAML, not private/draft paths.

Start Mobile Studio and the MCP client with the same private policy:

```sh
SYNORA_AI_FULL_POLICY=/absolute/synora.ai.full.local.json npx --no-install synora-mobile studio --project /absolute/consumer/mobile --port 7737
npx --no-install synora-mcp --project /absolute/consumer/mobile --tool mobile --mode full-access --policy /absolute/synora.ai.full.local.json
```

Tool list:

| Tool | Purpose |
| --- | --- |
| `mobile_full_list` | Eligible profile IDs, published flow IDs, active suite IDs and enabled case IDs only |
| `mobile_full_run` | Submit one exact flow with one device, or one suite with explicit device(s) and optional enabled case IDs |
| `mobile_full_status` | Native queue/run status and aggregate progress counts for this bridge's run IDs |
| `mobile_full_cancel` | Request cancellation of a run submitted by this bridge; completed operations are not rolled back |

Flow and suite examples (normal flow IDs are relative to `flows/`):

```json
{ "flow": "example.yml", "device": "demo-android" }
```

```json
{ "suite": "suites/synthetic/example.yml", "devices": ["demo-android", "demo-ios"], "selectedCaseIds": ["example-case"] }
```

The gateway checks the exact loopback Studio project fingerprint and sends the
private policy token only to the guarded native endpoints. The Studio
independently checks token, project, port, environment, device scope and
explicit suite selection. Unknown fields, environment override, auth/user
selection, inline test data, dataset override, master input, debug toggles and
case-evidence flags are refused. Native environment/data and ordinary
credential references already authored by the operator remain under the
normal runner's existing rules; the AI receives none of those values. Native
reports remain local; Full Access responses contain no raw logs, screenshots,
video, source, credential values, report contents or customer data. Automatic
case evidence is disabled on these requests; any explicit evidence command or
normal report behavior in a published flow remains subject to native device
and runner rules.

Queued work rechecks private operator permission before claiming resources and
again when starting execution; revoking the policy or changing the approved
environment/devices/token cancels queued work before native execution.
Published flow source fingerprints and suite plan fingerprints are checked
when execution begins. Revocation cannot undo or reliably interrupt an
already-started native action: use Studio cancellation, inspect local results
and clean up test data through approved project procedures. Existing Studio
leases and queue limits remain active. This bridge retains only its own run
handles in memory, not a durable cross-session run catalog. Use Studio History
for other or prior-run reports. Tests exercise the actual local Studio routes
with a fake native runner; no physical device or enterprise account was used.
