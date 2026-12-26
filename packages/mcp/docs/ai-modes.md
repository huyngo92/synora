# Synora AI permission modes

Choose a mode at MCP startup. A client cannot switch modes, edit the owner policy or elevate its own permissions through MCP. Keep just the intended connection enabled in the client.

| Mode | Plan | Run | Save | Scope |
|---|---|---|---|---|
| Default | Inspect/validate | No | No | Read-only local assets |
| `--mode planned` | Static draft plan and risk summary | No | No | No target access or project writes |
| `--mode approved` | Inspect/validate | Controlled read-only/isolated trial | Automatically record a new artifact only after verified PASS | Standing Test & Record operator policy |
| `--test-record` | Inspect/validate | Controlled trial | Individual one-time PASS proof commit | Same strict policy; legacy manual commit |
| `--allow-write` | Validate | No | Direct scoped authoring | Existing offline authoring |
| `--mode full-access` | Inspect/validate | Native approved Studio run, including ordinary test mutations | Direct scoped create/edit flows and suites | Owner-approved test workspace, no per-run approval |

**Full Access is deliberately powerful.** A run may create, update or delete test data, use configured credentials and interact with a test device. It is not the PASS-gated authoring mode. Only select it in an isolated test workspace with dedicated test accounts/devices, least-privilege connections and a cleanup plan. It is not arbitrary OS/shell access, source/credential export, unrestricted network access or approval for production. Naming an environment "qa" is not proof of endpoint isolation; the operator must review every actual target and stored suite. Existing runner protections still apply.

## Planned

```sh
node packages/mcp/bin/synora-mcp.js --project /absolute/test-workspace --mode planned
```

Use `<engine>_plan_draft` with the draft shape of its ordinary writer. It returns static validation, draft fingerprint, available counts and risk/overwrite indication. It never executes or saves. Switch to the Approved or Full Access connection deliberately to take action. A static plan is not an execution PASS.

## Approved (standing strict trial permission)

Initialize a disabled policy using the procedure in [AI Test & Record](ai-test-record.md), edit the allowed engines/targets once, then connect:

```sh
node packages/mcp/bin/synora-mcp.js --project /absolute/test-workspace \
  --mode approved --policy /absolute/test-workspace/synora.ai.local.json
```

Use `<engine>_trial_and_record`. It runs the exact draft through the existing guarded provider, records it automatically when the verification is eligible and PASS, and saves nothing on FAIL/BLOCKED or simulated PASS. You do not need a separate commit request; the one-use proof is consumed internally. Strict per-engine policy and new-file-only restrictions still apply. The two-step trial/commit tools remain available for explicit review.

## Full Access (standing native runner permission)

Initialize a separate local policy; this command generates a private 64-hex random token per engine and leaves every approval/engine disabled:

```sh
node packages/mcp/bin/synora-mcp.js --project /absolute/test-workspace \
  --mode full-access --init-policy --policy /absolute/test-workspace/synora.full.local.json
```

Edit the disabled template locally (mode 0600). Set the exact test environment and approved engine policies; keep generated tokens private. Example API policy with placeholder, not an actual token:

```json
{
  "version": 1,
  "projectRoot": "/absolute/test-workspace",
  "environment": "qa",
  "approvedTestEnvironment": true,
  "fullAccessApproved": true,
  "allConfiguredTargetsAreTest": true,
  "maxRuns": 20,
  "engines": {
    "api": {
      "enabled": true,
      "studioOrigin": "http://127.0.0.1:7733",
      "environment": "qa-isolated",
      "maxIterations": 100,
      "aiToken": "KEEP_THE_GENERATED_64_HEX_TOKEN"
    }
  }
}
```

Do not use the placeholder as a token. The policy binds the actual canonical project root, exact approved local Studio origin/port and engine environment. The outer category is one of synthetic, sandbox, dev, sit, qa, uat. Production/live categories and production-like engine names are refused. Full Access cannot determine whether a mislabeled endpoint is truly test; check connection config and environment contents before enabling it. Engine options such as Base URL, device names and Master workflow targets are specified in the engine's local policy, not supplied by the AI. No per-suite or per-step approval prompt is required within the standing approved test scope.

### Start native Studios using the same private policy

For the combined five-engine workspace (source checkout):

```sh
SYNORA_AI_FULL_POLICY=/absolute/test-workspace/synora.full.local.json \
  npm run studio:all -- --project /absolute/test-workspace
```

For an individual engine, start its normal Studio entrypoint with the environment variable and exact configured port/project. Example API:

```sh
SYNORA_AI_FULL_POLICY=/absolute/api-project/synora.full.local.json \
  npx --no-install synora-api studio --project /absolute/api-project --port 7733
```

An ordinary Studio without an explicit valid local policy **does not enable** the dedicated Full Access routes. Both gateway and Studio check the same policy, engine, canonical project, exact loopback address and private token. The UI and existing manual routes continue working independently. No token is returned to the AI. Restart MCP after policy changes; queued/in-flight native runs may need manual cancellation and already performed mutations are not rolled back by cancellation.

### MCP client

```json
{
  "mcpServers": {
    "synora-full-test": {
      "command": "node",
      "args": [
        "/absolute/synora/packages/mcp/bin/synora-mcp.js",
        "--project", "/absolute/test-workspace",
        "--mode", "full-access",
        "--policy", "/absolute/test-workspace/synora.full.local.json"
      ]
    }
  }
}
```

For a standalone engine add `--tool api|web|db|mobile|master` and set both policy projectRoot and --project to that engine project.

### Use

1. `ai_control_status` shows mode, enabled engines and remaining run submission budget (1–100 per session).
2. Create or update scripts and suites through the normal engine-scoped authoring tools. Existing explicit overwrite guards are preserved to prevent accidental file clobbering.
3. Use `<engine>_full_list` where supported and/or existing metadata tools; choose an actual suite/collection/flow.
4. Call `<engine>_full_run` for real execution using the configured Studio and pinned test environment. AI can run without asking for each operation; native engine permissions still apply (e.g. DB connection `allowWrite`).
5. Use `<engine>_full_status` and `<engine>_full_cancel` for the IDs created by that MCP session. Read detailed reports in Studio History. MCP returns safe run status/counts only, not raw query rows, HTTP payloads, credentials or screenshots.
6. If a submission times out its state is unknown; inspect Studio rather than automatically retrying. Turn off the policy/revoke token and cancel already queued or running jobs in Studio to stop work. Cancellation cannot undo committed external changes.

Full Access is not a security sandbox for arbitrary executable project code. The underlying runners may read/use owner-configured data, scripts, credentials and approved dependencies. Keep the OS process and test environment isolated and do not grant it access to production credentials. No actual corporate targets are exercised by the framework's release tests.

## Engine policy guidance

- API: exact environment, bounded iterations; full Bruno requests including POST execute through Studio.
- Web: exact environment and approved baseUrl, trusted reviewed suite, no insecure TLS or existing persistent login profile.
- DB: exact declared suite environment; normal native database connection configuration remains authoritative including write permissions.
- Mobile: exact environment and approved device profile names or explicit all-test-device approval; no AI-provided raw account/credential/data override.
- Master: exact declared scenario environment and explicit isolated project approval. See its guide for current allowed step types, child-run constraints and HTTP origins.

For full fields, supported scenarios and troubleshooting see the individual package's docs. The scope is limited by current engine capabilities, not OS administrator privileges.
