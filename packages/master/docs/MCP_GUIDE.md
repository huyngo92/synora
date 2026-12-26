# Master MCP workflow authoring

Master integrates with the shared Synora MCP gateway as a scoped project authoring provider. It does not open a network connection, execute a cross-tool workflow, start a child studio, schedule a run or send webhooks. The separate AI Test & Record mode executes bounded local set/wait drafts only. The gateway supplies the explicitly selected project root.

## Connect the AI client

Install the local gateway and point its stdio configuration at the Master project:

```sh
npm install --save-dev @synora-test/master @synora-test/mcp
npx synora-mcp --project /absolute/path/to/master-project --tool master
```

Default mode is read-only. Use `--allow-write` only when you want the AI client to save workflows. Omit `--tool master` to select the combined workspace (expects separate `api`, `web`, `db`, `master` and `mobile` directories). Ordinary authoring mode exposes no workflow execution. See the opt-in isolated trial mode below.

## Project layout

```text
project/
├── synora.config.json      # Optional branding
├── synora.master.json      # Runtime tool endpoints and approved origins
├── scenarios/              # Workflow YAML, MCP authoring scope
│   └── smoke.yml
├── config/                 # Local settings, outside MCP scope
└── runs/                   # Private evidence/reports, outside MCP scope
```

## Tools

| Tool | Inputs | Result |
|---|---|---|
| `master_list_workflows` | none | Scenario filenames, SHA256 and static validity |
| `master_read_workflow` | `file` | Normalized step/dependency plan and SHA256; no raw YAML |
| `master_validate_workflow` | `text` | Errors and warnings |
| `master_plan_workflow` | `text` | Ordered jobs, inputs, outputs and dependency edges |
| `master_save_workflow` | `file`, `text` | Creates one validated YAML file |
| `master_save_workflow` (overwrite) | plus `overwrite:true`, `expectedSha256` | Updates only the unchanged file the caller reviewed |

## AI-assisted workflow

1. List scenarios; inspect the normalized plan and hash if updating an existing workflow. For an edit, supply reviewed source YAML manually. Review which tool, suite and role the user wants.
2. Draft YAML using named steps and explicit variables. Never put credential literals into YAML.
3. Validate and inspect the dependency plan. Fix errors and resolve warnings with the user.
4. Save a new file or explicitly approve an overwrite using the latest hash.
5. The user reviews the file and runs `synora-master plan smoke.yml --project .` and then `synora-master run smoke.yml --project .` themselves. Actual execution requires running, locally configured child studios.

```yaml
name: Synthetic example
vars:
  sample: hello
steps:
  - id: initial
    tool: set
    with:
      vars:
        result: "${vars.sample}"
  - id: check
    tool: set
    with:
      vars:
        next: "${vars.result}"
```

Supported tool types: `api`, `web`, `database`, `mobile`, `http`, `wait` and `set`. MCP validation is static, not a guarantee that a runtime target exists or that assertions pass. HTTP requires approved runtime origins. Shell and webhook steps are not permitted by MCP. Files are constrained to direct YAML children of `scenarios/`; symlinks, hardlinks, large files and unsafe YAML structures are rejected. Existing files require explicit overwrite and a matching hash. Avoid unreviewed workflows, especially those that would perform external side effects when manually executed.

## AI Test & Record (operator-controlled)

Run the gateway in its separate test-and-record mode:

```sh
synora-mcp --project /absolute/path/to/master-project --tool master --test-record --policy /absolute/path/to/synora.ai.local.json
```

In the operator-owned, local policy JSON configure the Master entry under `engines.master`:

```json
{
  "enabled": true,
  "maxSteps": 20,
  "maxWaitMs": 1000
}
```

The entry above is the Master engine subsection, not an entire gateway policy file. All limits are optional except the explicit `enabled: true`. `maxSteps` defaults to 20, accepted range 1–50; `maxWaitMs` is a cumulative duration budget, defaults to 1000 milliseconds, accepted range 0–5000. Unknown fields or invalid limits block execution. Keep policy files local and editable only by the operator.

1. Prepare and validate a new workflow draft. The trial call is `master_trial_draft({draft:{file,text}})`, with the exact same draft argument structure as `master_save_workflow`.
2. The adapter runs the isolated local proof: native Master template resolution, sequential in-memory `set` assignments and real bounded `wait` timers. It returns only safe counts and a reason code. No project files, run history, secrets, config, external adapters or network are accessed.
3. Only `PASS` with `verification: "isolated-runtime"` is a valid local execution proof; the gateway binds the exact draft to that trial ID. Call `master_commit_trial({trialId})` only for the reviewed exact draft. Direct writes and overwrite are disabled in this mode.
4. If Master requires API, Web, DB, Mobile, HTTP, shell, webhook or scheduling, the AI trial blocks the whole workflow, including disabled external steps. Validate and test each engine under its own separately controlled policy, then the operator can review and manually execute an appropriate cross-tool scenario in Studio.

Supported workflow subset: root `name`, optional `description`, scalar `vars`, `steps`, optional `active: true` and `stopOnFailure: true`. Steps have unique IDs, literal `tool: set` or `tool: wait`, optional name/description and `enabled: true`, and a bounded `with` object. A set step assigns nonempty scalar values (`with.vars` or direct mapping); references must be complete exact expressions such as `${vars.sample}` or `${steps.previous.result}`. Wait accepts `seconds` or `sec` as a nonnegative numeric value (or an exact reference), including fractional seconds up to the configured budget. Conditions, retries, outputs, arbitrary templates, environment references, external steps and other fields are blocked. Missing references fail.

**Verification scope:** a successful local proof confirms only the isolated set/wait orchestration executes. It does not certify a network connection, an application response, business assertions, database state, mobile device or cross-tool execution. The summary states zero external steps and zero business assertions. Normal Studio execution and its safeguards are unchanged.

## Full Access (standing operator approval, native test execution)

Full Access is a **separate mode**, not the read-only/Planned or AI Test & Record trial. Start the local Master Studio with the same private Full Access policy file as the gateway:

```sh
SYNORA_AI_FULL_POLICY=/absolute/path/to/synora.ai.local.json synora-master studio --project /absolute/path/to/master-project --port 7736
synora-mcp --project /absolute/path/to/master-project --tool master --mode full-access --policy /absolute/path/to/synora.ai.local.json
```

The gateway policy must be an owner-only, mode 0600 regular `.local.json` file. Its envelope explicitly binds the canonical approved project root, a non-production test environment category, and owner attestations (`approvedTestEnvironment`, `fullAccessApproved`, `allConfiguredTargetsAreTest`). The following is the **engine subsection** under `engines.master`, not a complete policy (generate the private token locally; the placeholder below is not a valid token):

```json
{
  "enabled": true,
  "studioOrigin": "http://127.0.0.1:7736",
  "environment": "synthetic",
  "aiToken": "<unique random 64 lowercase hex characters>",
  "isolatedWorkflowProjectApproved": true,
  "approvedHttpOrigins": ["http://127.0.0.1:9000"],
  "maxChildRuns": 0
}
```

- The local Studio itself checks the protected operator policy and engine token on every dedicated AI Full endpoint, independently of the MCP client.
- `environment` must exactly match the stored scenario's explicit `env` or literal `vars.env` metadata. No inferred-only, inactive, mixed environment or production scenario.
- `approvedHttpOrigins` defaults to empty. Direct saved HTTP steps require literal URLs on exact operator-approved HTTPS or literal loopback HTTP origins, also allowed by the Master project manifest's native origin guard. No redirects, arbitrary invocation URL, credentials in URL, or target overrides.
- `maxChildRuns` defaults to zero and may be set to 1–20 only when the owner separately approves nested native execution across combined-workspace child Studios. Each child must be enabled in the same private policy, bound to the same exact environment, have its own token and canonical `<projectRoot>/<engine>` identity, and match the Master manifest's configured loopback endpoint. For Web, use the child's pinned policy base URL. For Mobile and DB, the child's approved device/connection policies are independently enforced by its own dedicated Full API. No generic child-run endpoints are used.

### Native workflow selection and results

1. Call `master_full_list({})` to identify eligible saved scenario filenames, SHA-256 hashes and enabled step IDs.
2. Call `master_full_run({file,expectedSha256,only?})` with the exact filename/hash and an optional nonempty list of selected enabled IDs. The server validates and enqueues the same snapshot. The normal Master Studio queue runs it; no raw inline YAML, target URL, variables, tool settings or scheduler overrides are accepted.
3. Call `master_full_status({runId})` to inspect state and aggregate counts. Only runs created through this MCP session are accessible; no raw logs, source, context, query rows, response payloads or credentials are returned.
4. If necessary, call `master_full_cancel({runId})` for a cooperative stop. A stop is **not** a rollback or guarantee that earlier writes or accepted child operations were undone.

Local `set` and `wait` steps and explicitly approved saved `http` steps run through the native Master engine. With `maxChildRuns` enabled, the constrained cross-tool subset accepts only literal saved asset selections:

| Master step | Allowed selection |
|---|---|
| API | `with.collection` or `with.collectionId` (exact existing ID) |
| Web | `with.suite` or `with.suiteId` (exact existing suite ID) |
| Database | `with.suite` or `with.suiteId` (exact suite YAML ID) |
| Mobile | `with.suite` or `with.flow` plus one explicit `with.device` |

Optional `with.env` / `with.environment` must match the policy exactly; child requests always pin the operator environment. Child steps cannot extract raw outputs, retry automatically, inject data files/variables, pick credentials or override targets. They receive normalized pass/fail and the native child-run receipt; inspect detailed reports manually in the appropriate Studio. Unsupported cross-tool steps are blocked rather than silently routed through an unguarded legacy runner.

**Important:** full access can create or modify real **test** data. The owner must isolate the test projects, credentials, configured endpoints, scenarios and HTTP origins before enabling it; an environment name or fingerprint alone cannot prove what external services do. No production policy, shell, webhook or schedule is exposed. A policy change blocks further guarded external dispatch; already accepted runs may need manual cancellation in Studio. Native PASS only describes executed scenario steps, not independent certification that every business assertion ran.
