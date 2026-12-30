# AI-assisted test authoring
Install the reviewed packages into a test workspace. Configure an MCP client to start the local stdio process (not a remote HTTP service).

```json
{
  "mcpServers": {
    "synora": {
      "command": "npx",
      "args": ["--no-install", "synora-mcp", "--project", "/absolute/test-workspace", "--allow-write"]
    }
  }
}
```

In clients using a different schema, set the equivalent command and args. For a single engine append `--tool web` (or api/db/master/mobile) and point `--project` at that engine's own directory. Never use an unknown downloaded MCP server; install and review the package first. Omit `--allow-write` to expose discovery/validation only.

```text
test-workspace/
├── api/       # Bruno collections and consumer environment config
├── web/       # browser flows and suites
├── db/        # SQL scripts and suites
├── master/    # multi-engine workflows
└── mobile/    # mobile flows, suites and device configuration
```

## Source checkout (before npm publication)

Build the workspace and use the MCP executable directly via Node in your client configuration. This keeps stdout reserved for JSON-RPC (do not use an npm script wrapper that prints a banner).

```json
{
  "mcpServers": {
    "synora-dev": {
      "command": "node",
      "args": ["/absolute/synora/packages/mcp/bin/synora-mcp.js", "--project", "/absolute/test-workspace", "--allow-write"]
    }
  }
}
```

Use an absolute path to a Node 24 LTS executable if the client does not inherit your shell PATH. Build the framework first. Start the normal Studio separately to execute a scenario; the shared gateway itself is an offline authoring aid.

## Permission modes

Choose [Planned, Approved or Full Access](ai-modes.md) at startup. Default read-only, ordinary authoring and strict two-phase Test & Record remain available.

## Controlled Test & Record

Use the separate [AI Test & Record mode](ai-test-record.md) to run a limited policy-controlled trial and save only after verified PASS. The default and direct-authoring modes below do not execute tests.

## Workflow
1. Ask the AI to list the existing assets and propose a scenario from requirements.
2. Ask it to validate inputs and choose the correct runner syntax, then write a new flow/suite.
3. Review changed files, especially SQL, requests, expected results and device interactions; the gateway does not execute generated code.
4. Configure actual environments/credentials separately. Open the appropriate Studio and choose the reviewed suite before starting a run.
5. Inspect results, evidence and reports locally; adjust and revalidate.

Do not paste credentials or real customer data into tool arguments. Tool output is intended as authoring metadata, not a source dump. Validation checks syntax/structure only; it cannot confirm business correctness, database state or live element selectors. The Mobile package also has its separate explicitly configured live recorder/device MCP; see mobile docs.

Writes are limited by the individual adapter's permitted file types, project-root checks and overwrite guard. Treat the MCP client and project as trusted local software. Keep `--allow-write` disabled for general discovery and enable it only in a dedicated test workspace.

## Owner-local provider hooks

Programmatic provider hooks documented by individual engines are for explicitly
trusted local JavaScript hosts only. No MCP mode exposes a provider loader, raw
response/row capture, private context or arbitrary module paths. Neither a
provider entry in AI policy nor a tool argument grants permission to activate
one. Planned remains offline; Approved and Full Access still use the installed,
reviewed engine adapters and their existing policy gates. Provider exceptions
are not returned, and controlled trial summaries expose only allowlisted
aggregate metrics and reason codes.
