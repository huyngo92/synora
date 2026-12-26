# AI-assisted database authoring

The database MCP adapter works with the Synora local stdio gateway. Point the gateway at a **consumer project**, not the installed package. Default authoring mode never opens a database connection, runs queries, modifies records, reads connection configuration, or exports SQL results. The explicitly enabled AI Test & Record mode adds a narrowly controlled, read-only PostgreSQL trial described below.

## Connect the MCP client

Local stdio command:

```sh
npx synora-mcp --project /absolute/path/to/database-project --tool db
```

The default is read-only. For reviewed authoring, add `--allow-write` explicitly:

```sh
npx synora-mcp --project /absolute/path/to/database-project --tool db --allow-write
```

Use the corresponding command and argument array in your MCP client's configuration. Keep the project boundary narrow; do not point the gateway at your home directory. The write switch authorizes file authoring, not database execution.

## Tools

| Tool | Purpose |
| --- | --- |
| `db_list_assets` | Discover scoped script and suite filenames only. |
| `db_validate_script` | Check supplied SQL splitting or comparison JSON; report statement/count metadata and whether execution would need write approval. |
| `db_write_script` | Validate and create a SQL or comparison JSON script under `scripts/`. Existing files require explicit `overwrite: true`. |
| `db_validate_suite` | Validate suite YAML, check script/dataset references and expected count fields. This does not read dataset rows. |
| `db_write_suite` | Validate and create suite YAML under `suites/`, with explicit overwrite guard. |

## Authoring example

1. Ask the assistant to list existing assets and propose a new smoke query. Provide the approved database connection **alias**, never a username or password.
2. Validate and save a script:

   ```json
   {"path":"scripts/smoke/check.sql","content":"SELECT 1 AS result;"}
   ```

3. Validate and save a suite:

   ```json
   {"path":"suites/test/smoke.yml","content":"name: Demo smoke\nscripts:\n  - path: scripts/smoke/check.sql\n    db: example\n    expectedRows: 1\n"}
   ```

4. Review the SQL and the suite in your own project. Configure the connection using the [configuration reference](CONFIGURATION.md). Open Database Studio and select the suite/script manually. Default MCP authoring has no execution capability.

Authoring paths are relative, limited to the expected script/suite folders and file extensions. Symlink, hardlink, traversal, sensitive filenames and ambiguous overwrites are rejected. No source file contents are returned by listing. Static validation is **not** a syntax check against every database dialect, nor proof that a query is safe or correct. Use a least-privilege database account and a non-production environment for reviewed execution.

## AI Test & Record: controlled PostgreSQL trial

Use a separate gateway invocation (not ordinary `--allow-write`):

```sh
npx synora-mcp --project /absolute/path/to/database-project --tool db \
  --test-record --policy /absolute/path/to/synora.ai.local.json
```

The operator manually configures a dedicated PostgreSQL **isolated test** database and a non-privileged, read-only login. Grant only CONNECT, schema USAGE and SELECT on the specific ordinary test tables; no write rights, ownership or privileged role memberships. Set the role's default transaction to read-only as additional defence. A database administrator must provision these before enabling the local policy. The assistant cannot provision or change targets, credentials, permissions or policy.

Use a private, operator-owned policy file outside authoring directories, never in Git. In the gateway's `engines.db` object, define the following (all values are illustrative, replace them manually for your dedicated test environment):

```json
{
  "enabled": true,
  "mode": "postgres-readonly",
  "isolatedTestApproved": true,
  "target": {
    "host": "localhost.example.test",
    "port": 5432,
    "database": "qa_fixture",
    "user": "qa_readonly"
  },
  "connectionEnv": {
    "host": "SYNORA_QA_DB_HOST",
    "port": "SYNORA_QA_DB_PORT",
    "database": "SYNORA_QA_DB_NAME",
    "user": "SYNORA_QA_DB_USER",
    "password": "SYNORA_QA_DB_PASSWORD"
  },
  "timeoutMs": 5000,
  "approvedQueries": [
    {
      "sha256": "<64 lowercase hexadecimal characters>",
      "expectedRows": 1
    }
  ]
}
```

- Provide the named environment variables locally to the MCP process without exposing them to the assistant. The host, port, database and login must exactly match the configured target. The actual server session must confirm the database, user, non-privileged role and read-only transaction.
- TLS certificate validation is mandatory. The optional `allowLoopbackPlaintext: true` is accepted only for the literal addresses `127.0.0.1` and `::1`.
- Human reviewers approve the exact SQL source SHA-256 (including whitespace and newline) and expected returned-row count. To calculate a digest locally from reviewed draft bytes, use `shasum -a 256 /path/to/reviewed-draft.sql`. This approval is not writable through MCP. A changed draft requires a new human-reviewed digest.
- Only one SQL script is trialled. Example: `SELECT id, label FROM public.fixture WHERE id = 1 LIMIT 2;` (assuming a plain table with an integer ID and bounded VARCHAR label). Fully-qualified ordinary tables, explicit built-in bounded columns, an optional single simple equality and a required LIMIT of 1–100 are accepted. No CTE, joins, subqueries, functions, locks, procedures, DML/DDL, SQL comments, multiple statements, custom types, unbounded text columns, RLS, inheritance, views or foreign tables. Comparison JSON, suite trials, Oracle and SQL Server are blocked; offline authoring remains available.
- The runner opens a fresh connection, begins READ ONLY, sets a restricted search path and timeouts, checks server role/table/column metadata under a read lock, then executes the approved SELECT. It rolls back and closes the connection after the trial, even on mismatch. This does not protect against a malicious database operator or custom server extension; the explicitly approved isolated server is a trusted boundary.
- `db_trial_draft` receives the original SQL authoring arguments as `draft`. It returns only bounded verdict metadata and counts, never row content, connection details, SQL or credentials. PASS requires the exact approved number of **returned** rows (up to the LIMIT); it does not assert total table size. A supported actual trial has `verification: "live-readonly"`. A failure or blocked request cannot be committed.
- `db_commit_trial` receives the PASS trial ID. The gateway binds the trial to the exact tested draft and only permits new-file creation once, subject to file guards. No official file is written during trial. Use a new file for a revised script.

This is intentionally a narrow first release. Do **not** point it at production or a shared write-capable business target. SQL mutation testing and unsupported engines require separate human-reviewed execution in the normal Studio. The tests exercise the connection/transaction state machine using a simulated PostgreSQL client; no external database or live PostgreSQL server was used in package verification.

## Full Access: native test Studio execution

Full Access is distinct from the PostgreSQL read-only trial. It is only for an operator-preapproved **dedicated, isolated test** Studio. Unlike the trial, the native runner may execute DML, DDL and other SQL supported by its configured engine when its connection's `allowWrite` option and normal execution guards permit it. It uses existing reviewed suites and the native queue/reporting workflow; it does not require a separate digest for each script.

Before enabling this mode:

1. Start DB Studio locally with the dedicated test project and review its connection configuration. Every alias the suite can use must point exclusively to a disposable, isolated test database. The environment label is a scope check, **not** proof of the physical database target.
2. Declare exactly one explicit environment on the suite YAML, e.g. `env: [qa-isolated]`. Missing environment, mixed labels, inactive suites or a label different from the owner-approved environment are rejected. Obvious production/live labels are blocked; do not use other aliases for production.
3. In the gateway's private owner-authored Full Access policy, set the DB engine's policy to the actual local Studio origin and exact environment (example below; see the gateway guide for the enclosing policy and CLI mode). Do not enable this for a shared or production project.

```json
{
  "enabled": true,
  "studioOrigin": "http://127.0.0.1:7735",
  "environment": "qa-isolated",
  "aiToken": "<64 hexadecimal characters generated locally>"
}
```

Use the **same private, owner-only policy file** in the gateway and Studio. The enclosing policy must explicitly approve the dedicated test project, environment and Full Access; see the gateway guide for the complete JSON schema. Generate the DB engine token locally (for example, 32 random bytes encoded as hex), store it only in the private policy and never in Git or AI arguments. Start the Studio with its local policy and connect MCP:

```sh
SYNORA_AI_FULL_POLICY=/absolute/private/synora.ai.local.json npx synora-db studio --project /absolute/test-db-project --port 7735
npx synora-mcp --project /absolute/test-db-project --tool db --mode full-access --policy /absolute/private/synora.ai.local.json
```

Full endpoints are disabled on a normal Studio launch without this approval. Both the approved loopback Studio port and secret token are verified server-side; the gateway automatically sends the token, never exposing it in a tool schema or result. The gateway checks the Studio's engine and SHA-256 fingerprint of the canonical local project path before calling it. The Studio validates the private approval and exact suite environment at submission, before dequeuing, and at each script boundary. Removing or changing the private policy/token, or revoking the suite environment/active state, prevents queued runs and further scripts from starting; an already executing statement cannot be undone. Selected script IDs are fixed when queued, including when the whole suite was selected. No AI-supplied endpoint, credentials, connection alias, dataset, SQL text, environment override, variable injection or debug option is accepted by these execution tools.

| Full Access tool | Behavior |
| --- | --- |
| `db_full_list` | Discover active eligible suites and counts only (bounded list). |
| `db_full_run` | Enqueue an existing suite, optionally select an explicit non-empty list of its script IDs. Omitting `scriptIds` selects the suite's current scripts. |
| `db_full_status` | Inspect bounded counts and status of a run started by this MCP session. |
| `db_full_cancel` | Cancel a queued run or request cooperative cancellation of a running run started by this session. |

Example run request:

```json
{"suiteId":"smoke.yml","scriptIds":["fixture/read.sql","fixture/seed.sql"]}
```

All execution is routed through the already-running native DB Studio; a regular Studio History entry and reports are produced. The MCP response exposes only the run ID, lifecycle status, selected/completed/pass/fail counts and cancellation state. It does not return raw SQL, query rows, credentials, report contents or logs. Existing run IDs from other clients and previous MCP sessions are not accessible through these tools.

**Cancellation is not a rollback guarantee.** The ordinary runner commits successful scripts; already committed statements, DDL or driver effects may remain even if a later script fails or cancellation is requested. SQL and project configuration can change locally; Full Access is a trust decision for the entire isolated test workspace. Use Planned/Approved or read-only trial for more restrictive review. The Full Access test suite uses a local HTTP Studio and a synthetic DB adapter; no real database was reached in verification.
