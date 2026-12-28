# Master Studio · User guide

Master coordinates test workflows across API, Web, DB and Mobile Studios. Each job runs in the declared order, passes outputs through a shared context and contributes to one orchestration report. The Studio shows the dependency graph, live progress and local run history. Independent scenarios can run concurrently within a bounded queue.

## 1. Install and prepare a workspace

Requirements:

- Node.js 22.18 or later, npm, and a local project directory.
- Each external test tool must be installed and configured in its own project. Review its environment, fixtures and target permissions before using a Master workflow.
- A locally installed supported Chromium browser is needed only for PDF generation. Use HTML print if browser PDF generation is unavailable.
- Access to actual devices, databases or service targets is managed by the respective child studio. The example below requires none.

```sh
mkdir master-project
cd master-project
npm init -y
npm install --save-dev @synora-test/master
mkdir scenarios
```

Recommended workspace layout:

```text
master-project/
├── package.json
├── package-lock.json
├── synora.master.json          # Explicit child studio endpoints and policy
├── synora.config.json          # Optional project branding
├── scenarios/
│   ├── smoke.yml               # Full orchestration workflow
│   └── regression.yml          # Another independently selectable workflow
├── config/
│   ├── tools.json              # Saved Studio tool switches
│   └── schedules.json          # Created only when scheduling is enabled
├── runs/
│   ├── <run-id>.json           # Execution record and context (private)
│   ├── <run-id>.html           # CLI-generated HTML report
│   └── allure/                # Per-run sanitized Allure evidence
└── .gitignore
```

Ignore runtime output and machine-specific settings before committing:

```gitignore
node_modules/
runs/
config/tools.json
config/schedules.json
*.local.*
.env
```

Keep test credentials and actual environment data inside the relevant child projects, not in Master scenario YAML.

## 2. Configure child studios

Create `synora.master.json`. The fully local smoke example in section 3 runs with this manifest even if no child studio is running:

```json
{
  "tools": {
    "api": { "endpoint": "http://127.0.0.1:7733" },
    "web": { "endpoint": "http://127.0.0.1:7734" },
    "database": { "endpoint": "http://127.0.0.1:7735" },
    "mobile": { "endpoint": "http://127.0.0.1:7737" }
  },
  "httpOrigins": [],
  "allowSchedules": false
}
```

Only include the tools you intend to use. Endpoints must be local HTTP origins with explicit ports: `127.0.0.1` or `localhost`, not a remote server, URL path or credentials. Master checks the existing endpoints and never installs packages or starts processes automatically.

Start each required studio in its own terminal and project using its documented CLI:

```sh
npx synora-api studio --project /path/to/api-project --port 7733
npx synora-web studio --project /path/to/web-project --port 7734
npx synora-db studio --project /path/to/db-project --port 7735
npx synora-mobile studio --project /path/to/mobile-project --port 7737
```

Use each command only after installing the corresponding package in that project. From the Master directory, verify availability:

```sh
npx synora-master doctor --project .
```

The tool list shows its enabled state, configured port and whether the endpoint responds. An available endpoint is not evidence that a child suite, account, device or database is ready.

Optional `synora.config.json` customizes the UI:

```json
{
  "branding": {
    "productName": "Example QA",
    "organizationName": "Quality Engineering",
    "footer": "Example QA Studio",
    "accent": "#0066B3"
  }
}
```

A project-local PNG, JPEG or WebP may be supplied in `branding.logo` as a relative path.

## 3. Create and run your first workflow

Save this complete synthetic scenario as `scenarios/smoke.yml`. It uses only in-process Set and Wait jobs and does not connect to external services.

```yaml
name: Local smoke
description: Verify data passing between orchestration steps
env: [local]
active: true
vars:
  sample: hello
steps:
  - id: initial
    name: Prepare synthetic data
    tool: set
    with:
      vars:
        result: "${vars.sample}"

  - id: check
    name: Propagate previous result
    tool: set
    with:
      vars:
        copied: "${steps.initial.result}"

  - id: pause
    name: Finish workflow
    tool: wait
    with:
      seconds: 0
```

Plan before executing:

```sh
npx synora-master plan smoke.yml --project .
npx synora-master run smoke.yml --project .
```

The plan shows each job, tool state, inputs, outputs, dependency warnings and errors. Execution streams step and context events, records the final result and writes HTML and JSON to `runs/`. The CLI exits with code 0 for pass, 1 for a failed or cancelled run, and 2 for invalid commands or configuration. The synthetic workflow requires no API, Web, DB or Mobile connection.

## 4. Workflow structure

| YAML field | Purpose |
|---|---|
| `name`, `description` | Scenario title and context |
| `env`, `owner`, `active` | Filterable environment/owner metadata and active state |
| `vars` | Initial context values; avoid credentials |
| `tools` | Override global tool switches for this scenario |
| `stopOnFailure` | Stop the remaining workflow after failure (default) |
| `steps[].id`, `name`, `tool` | Unique step identifier, readable label and execution adapter |
| `steps[].with` | Inputs passed to that tool after variable substitution |
| `steps[].outputs` | Named output extraction rules |
| `steps[].enabled`, `when` | Disable or conditionally execute an individual step |
| `steps[].retry`, `timeout` | Retry count/delay and timeout in seconds |
| `steps[].continueOnError` | Permit later steps after a job fails |

Use `${vars.key}` for context references and `${steps.previousId.output}` for explicit dependency references to earlier steps. Set steps publish variables as named outputs automatically. A missing required value or failed upstream job may prevent downstream execution. Do not weaken assertions merely to make a workflow pass.

An example of a conditional job:

```yaml
  - id: finish
    tool: wait
    when: "${vars.sample} == 'hello'"
    with:
      seconds: 0
    retry:
      count: 1
      delaySec: 1
    timeout: 10
```

Tool inputs are specific to each adapter:

| Tool | Typical `with` keys | Notes |
|---|---|---|
| `api` | `collection`, `env`, `folder`, `envVars` | Select a declared collection and environment. Normalized request results are available; raw response body extraction is intentionally unsupported. |
| `web` | `suite`, `browser`, `headed`, `data` | Select a discovered suite or flow; overrides target declared JSON data files. |
| `database` | `suite`, `scripts` | Uses selected declared SQL scripts. Runtime DB variable overrides are not supported; configure datasets in the DB project. |
| `mobile` | `suite` or `flow`, `device`, `env`, `dataset` | Use discovered workflow/device and approved dataset; direct flow requires device. Do not inject arbitrary auth data. |
| `http` | `url`, `method`, `body`, `headers`, `expectStatus` | Exact target origin must appear in `httpOrigins`; redirects are denied. |
| `wait` | `seconds` | Wait for a bounded workflow interval. |
| `set` | `vars` | Assign synthetic values or resolved context. |

Tool-specific target identifiers must match the child Studio discovery list. Exact legacy API identifiers may be resolved from child discovery alias metadata, if unambiguous. The canonical child ID is always used for dispatch. Plan rejects raw API response payloads, raw DB row extraction and DB runtime variable overrides before executing any step; configure declared child datasets or use normalized API status/method outputs. Before connecting a workflow, verify each target with the child tool's own UI. A Master orchestration job is not the same as a child test case; inspect both reports to understand failures.

## 5. Studio, selection and parallel runs

Launch the workbench:

```sh
npx synora-master studio --project . --port 7736
```

Open `http://127.0.0.1:7736` in your browser.

1. **Kịch bản / Scenarios:** select an existing scenario or create a new file. Edit YAML, save and inspect the planned workflow graph.
2. Review the tool switches, variable overrides, planned dependencies and any validation notices. Select only necessary steps; deselecting an upstream producer may leave a downstream job without inputs.
3. Start the reviewed workflow. The live view tracks current step, status, job logs and data events. Click a step in the graph or list to inspect its details.
4. Use History to reopen completed runs, inspect results and cancel active/queued work where applicable. Check child Studio evidence for the exact underlying test result.

CLI selective run and overrides:

```sh
npx synora-master run smoke.yml --project . --only initial,check
npx synora-master run smoke.yml --project . --var sample=example
npx synora-master plan smoke.yml --project . --tool mobile=off
```

The Studio queues multiple scenario runs. Default maximum is five parallel workflows; choose a lower value when adapters share scarce resources:

```sh
MASTER_MAX_PARALLEL=2 npx synora-master studio --project . --port 7736
```

Individual steps within one workflow run in declared order. Child studios enforce their own concurrency and device locks. Master parallelism does not guarantee simultaneous execution on one physical device or database.

## 6. Reports and evidence

Open **History** to access the completed workflow:

- **HTML report:** overall status, timing, environment, job details, outputs, local logs and links to child reports. The report is printable and uses bundled fonts.
- **PDF:** downloads a print-layout report from the Studio. If unavailable, use the browser's Print / Save as PDF from HTML.
- **Allure 3:** one orchestration run, grouped by tool and step, with normalized execution status, duration, attempts, dependency information and environment evidence. This does not duplicate each underlying device or browser case attachment.

Regenerate a finished Allure report from its exact run ID:

```sh
npx synora-master allure RUN_ID --project .
```

HTML/JSON records can contain actual resolved local data, logs or child report links. Keep `runs/` private; review any report before sharing. Allure intentionally excludes raw secret-bearing payloads.

## 7. Scheduling and automation

Scheduling is disabled by default. To explicitly permit schedules, review the relevant scenarios, set `"allowSchedules": true` in `synora.master.json` and restart Studio. **Lịch chạy / Schedules** accepts a five-field cron expression, scenario and label. Enable only reviewed jobs. Existing schedules use local time while the Studio process is running. Automatic webhooks and arbitrary shell commands are disabled in the standalone package.

For AI-assisted static authoring, follow the separate [MCP guide](MCP_GUIDE.md). MCP cannot execute or schedule workflows.

## 8. Troubleshooting

| Symptom | What to check |
|---|---|
| Studio does not open | Run the command from the correct project directory; check that the supplied port is available. |
| Tool unavailable | Review `synora.master.json` and run `doctor`. Start the correct local child Studio; Master does not start it. |
| Plan reports unresolved references | Check step ordering, variable names, outputs, enabled tools and selection. |
| Run remains queued | Inspect active runs and child Studio resource limits; wait or cancel only the relevant run. |
| Adapter returns no suite or mismatch | Discover the exact suite/collection in the child Studio and update the workflow. |
| Device/DB/API failure | Review the child Studio's connection, target environment, fixtures and its own failure evidence; Master availability is insufficient. |
| DB variable override rejected | Move approved parameters into the declared DB suite/dataset configuration. |
| PDF unavailable | Install a supported Chromium browser or print the HTML report directly. |
| Allure unavailable | Confirm Node.js >=22.18, installed package dependencies and a completed run ID. Preserve the original HTML report. |

## Safety boundary

Master listens on loopback only. Do not expose it through an untrusted proxy. Generic HTTP steps need an explicitly allowed origin and reject redirects. Imported workflow files should be reviewed before execution; credentials remain in child projects. Shell execution is unsupported, webhooks do not send automatically, and schedules require explicit project opt-in. No external services are necessary to verify the synthetic example above.
