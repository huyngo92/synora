# AI Test & Record — operator-controlled trials

Use this mode to let an AI run a limited draft, correct a failed assertion, and save the exact new artifact only after verified PASS. The framework never enables unrestricted execution or auto-approves side effects.

## Modes

| Mode | Discovery and draft validation | Official file writes | Target execution |
|---|---|---|---|
| Default | Yes | No | No |
| `--allow-write` | Yes | Direct validated authoring | No |
| `--test-record --policy …` | Yes | Only exact verified PASS with one-time proof | Only enabled, engine-restricted trials |

The modes cannot be combined. If an agent connects to multiple MCP servers, use only the controlled server for trials. The separate authoring/Recorder entrypoints are not governed by this gateway; permissions are per process. Do not expose an unrestricted writer to an AI that must obey trial gating.

## Set up a local policy

Recommended: Node 24 LTS, macOS/Linux. Policy and audit files use owner-only permissions and fail closed if permissions or file identity cannot be verified (the current controlled mode is not enabled on Windows). From a source checkout, after `npm ci --ignore-scripts` and `npm run build`:

```sh
node packages/mcp/bin/synora-mcp.js --project /absolute/test-workspace \
  --init-policy --policy /absolute/test-workspace/synora.ai.local.json
```

This creates a disabled, owner-only template and refuses to replace an existing file. No engine can run until the operator edits the file, sets `approvedTestEnvironment:true` and enables the exact engine policy. For a single engine, initialize the policy against that engine's project directory and use `--tool api|web|db|master|mobile` when connecting. For all engines, use the root holding the five named subdirectories. The policy is bound to that absolute canonical project path, not the current working directory.

Example: only the operator's own loopback health endpoint and bounded local Master steps are approved.

```json
{
  "version": 1,
  "projectRoot": "/absolute/test-workspace",
  "environment": "synthetic",
  "approvedTestEnvironment": true,
  "maxTrials": 10,
  "proofTtlSeconds": 300,
  "engines": {
    "api": {
      "enabled": true,
      "origin": "http://127.0.0.1:8080",
      "paths": ["/health"],
      "timeoutMs": 3000
    },
    "web": {"enabled": false},
    "db": {"enabled": false},
    "mobile": {"enabled": false},
    "master": {"enabled": true, "maxSteps": 10, "maxWaitMs": 500}
  }
}
```

Environment categories: synthetic, sandbox, dev, sit, qa, uat. Production is not accepted. Per-engine approvals must independently identify the intended test target. This label is **not** proof of an environment's identity: it is the operator's responsibility to authorize only isolated test targets. Do not include credentials, access tokens or live customer data in policy or drafts. DB credentials are referenced through local environment-variable names per its guide.

The local filename must end in `.local.json`, be a regular non-symlink/non-hardlinked file owned by the current Unix user, with permissions no broader than 0600:

```sh
chmod 600 /absolute/test-workspace/synora.ai.local.json
```

Keep policy and audit files Git-ignored. Restart MCP after a policy change; the running server rejects revoked/changed policies and cannot issue or redeem a stale proof.

## Connect the AI client

For source development:

```json
{
  "mcpServers": {
    "synora-controlled": {
      "command": "node",
      "args": [
        "/absolute/synora/packages/mcp/bin/synora-mcp.js",
        "--project",
        "/absolute/test-workspace",
        "--test-record",
        "--policy",
        "/absolute/test-workspace/synora.ai.local.json"
      ]
    }
  }
}
```

After npm publication, use `npx --no-install synora-mcp` with the same project and policy options. Use Node directly for stdio integration, not an npm script wrapper with a banner.

## What happens when the AI tries a draft?

1. `ai_control_status` shows the approved environment category, enabled engines, remaining session attempts, current activity and pending proofs. It never reveals connection values.
2. Use each engine's normal list/validate tool to construct a new draft. Do not create official files in this mode.
3. Call `<engine>_trial_draft({draft: ...})`. The draft must match the engine's normal authoring schema, and the adapter checks the restricted subset before execution.
4. A failure or blocked operation returns safe reason codes and limited counts/status, never SQL rows, HTML, response payloads, credentials, screenshots or raw logs. Adjust the draft or ask the operator to revise policy. Policy changes require restart.
5. A verified PASS returns an expiring `trialId` bound to the exact draft bytes, engine, project and policy snapshot. Only then call `<engine>_commit_trial({trialId})`. No other arguments are accepted. The token is one-use, non-transferable to another engine/session, and consumed even if the destination exists. No file overwrite is allowed.
6. Review the resulting file before manually running it in Studio. Trial success applies only to the specific scope, fixture, assertions and target actually exercised; it does not attest a full suite or future runtime environment.

Trials are serialized across all engines. The policy bounds each gateway session to 1–50 attempts and proof lifetime to 30–600 seconds; individual providers additionally bound execution time, requested rows or steps. In-memory proofs are lost on restart. Audit entries are appended to `synora.ai.local.json.audit.local.jsonl` with 0600 permissions, tracking start/result/commit and draft SHA256, never raw drafts or endpoints. A policy or audit error stops new operations. A post-save audit error is reported explicitly.

## Engine support and boundaries

| Engine | Verified trial | Blocked / not attested |
|---|---|---|
| API | Direct unauthenticated GET/HEAD to operator-approved exact path/origin, status assertion | POST/PUT/PATCH/DELETE, request body, auth, query variables, redirects; not a full Bruno suite |
| Web | Chromium with a bounded static HTML snapshot fetched from an exact loopback fixture, read-only assertions | Interaction, login, JS execution, forms, external resources, arbitrary site navigation or full suite |
| DB | PostgreSQL only, exact operator-approved SELECT digest, test role/session read-only, safe table/column checks and bounded expected row count | Mutating SQL, functions/procedures, unsupported SQL, Oracle, SQL Server, full suite |
| Mobile | Android observe-only: exact operator-established loopback Appium session, app/activity identity and approved accessibility-ID visibility; separate synthetic assertion mode | Simulated PASS cannot commit; iOS live, session creation, login, input, tap, swipe, screenshots and text capture are blocked |
| Master | Actual bounded local `set` and `wait` resolution | Cross-tool/HTTP/shell/schedule, no claim of business assertion or external connectivity |

Android observation requires a dedicated, already established, non-concurrent synthetic Appium session and explicit operator approval. The adapter does not start or stop the session; it checks app/activity identity before and after its bounded element queries. A fake-driver PASS is not actual device evidence.

No method label alone guarantees a safe endpoint: even GET can have application side effects. Approve only known read-only routes on dedicated test systems. The DB mode requires a deliberately provisioned nonprivileged read-only role and owner-approved query bytes; database and application permissions must enforce isolation independently of the AI. A trial does not make an arbitrary future manual run read-only. For actions that need creating/deleting data, use a separately reviewed manual suite with explicit environment and rollback/cleanup plan. Do not add broad mutation switches to the AI policy.

## Detailed policy schemas

- [API trial](../../api/docs/mcp.md)
- [Web trial](../../web/docs/mcp.md)
- [DB trial](../../db/docs/MCP_AUTHORING.md)
- [Mobile trial](../../mobile/docs/mcp.md)
- [Master trial](../../master/docs/MCP_GUIDE.md)

The links above are for the source monorepo. After installing individual packages, use their own `docs/` folders.
