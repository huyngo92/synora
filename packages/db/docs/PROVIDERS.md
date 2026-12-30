# Owner-local database providers

`planTrustedSuite` and `runTrustedSuite` are explicit JavaScript package exports for embedding the runner in a trusted local test orchestrator. They are not HTTP routes, MCP capabilities, configuration plugins or AI approval mechanisms. Existing CLI, Studio and MCP behavior is unchanged.

## Reviewed execution

Use an active suite with exactly one explicit non-production environment. Select the exact script IDs, declared connection aliases, datasets and assertions. The plan contains hashes and execution metadata, **not database rows, raw SQL, credentials or dataset values**. Inspect the real SQL and dataset in your private project before retaining its plan digest.

```yaml
# suites/fixture.yml
env: [test]
scripts:
  - path: scripts/fixture.sql
    db: test_database
    binding: {mode: positional, order: [id, label]}
```

The project declares the connection alias in `synora.db.json`. A dedicated test alias must explicitly use `allowWrite: true` for the following seed script. Pair the file with a flat `scripts/fixture.data.json` dataset; an owner-local caller can provide a reviewed override instead.

```sql
SELECT id FROM example_fixture WHERE id = $1;
INSERT INTO example_fixture (id, label) VALUES ($1, $2);
SELECT id FROM example_fixture WHERE id = $1;
```

```js
const { planTrustedSuite, runTrustedSuite } = require('@synora-test/db');

const selection = {
  environment: 'test',
  scriptIds: ['fixture.sql'],
  writeScripts: ['fixture.sql'],
  datasets: { 'fixture.sql': [{ id: 10, label: 'synthetic fixture' }] },
  assertions: { 'fixture.sql': [0, 1, 1] }
};

// Phase 1: inspect SQL/inputs and plan; retain the approved plan privately.
const proposal = await planTrustedSuite(projectDirectory, 'fixture.yml', selection);

// Phase 2: execute only after the owner has separately reviewed and retained
// the exact plan. Do not mechanically approve an untrusted proposed plan.
const approvedPlan = readOwnerReviewedPlan();
const result = await runTrustedSuite(projectDirectory, 'fixture.yml', {
  ...selection,
  approval: approvedPlan,
  signal: controller.signal,
  onRawResult: async ({ scriptId, steps }) => {
    // Trusted owner-local memory only. Never send these rows to a report,
    // HTTP endpoint, MCP tool, log, trace or untrusted consumer.
    privateContext.set(scriptId, steps);
  }
});
```

The approval binds the canonical project path, suite, allowed environment, selected scripts, SQL bytes, config bytes, dataset bytes and overrides, explicit assertions, binding definitions, connection aliases and resolved connection target environment variables. Changing the plan rejects execution before any connection. It is an integrity check, not a permission service. Do not derive approval from AI or remote inputs. Database privileges and approved test connectivity remain the security boundary.

### Inputs and limits

- `scriptIds`: exact enabled script IDs relative to `scripts/`; omitted selects all enabled suite scripts. Explicit empty or duplicate selections are rejected. Existing suite ordering is retained.
- `datasets`: owner-local scalar-row arrays keyed by script ID; only a script with a declared binding and dataset may be overridden. All selected data and bind parameters are validated before the first connection.
- `writeScripts`: exact script IDs permitted to contain DML. Both an approved ID and an alias explicitly configured with `allowWrite: true` are required.
- `assertions`: exact expected row/affected-row counts per statement, repeated per dataset row. Read-only scripts may use the ordinary `expectedRows` or `null` for execution-only checks. Writable scripts require **every** statement count, a leading read and a trailing read. An unmatched count rolls back the script.
- Supported reviewed SQL is static SELECT/read-only CTE and scoped INSERT/UPDATE/DELETE/MERGE. UPDATE/DELETE require an explicit WHERE. Quoted templating, ad hoc transaction controls, DDL and opaque stored procedures/PL/SQL blocks are rejected because they cannot be guaranteed rollback-safe here. The SQL screen is conservative, not a full parser or proof of side-effect safety.
- PostgreSQL binds must use contiguous positional indices in a statement; named Oracle/SQL Server bindings are validated and passed only to statements referencing them. No dataset is interpolated into SQL.
- Comparison JSON supports two or more distinct read-only configured aliases in `validation_query`. For a suite declaring `source_db` and `target_db`, specify exactly `source` and `target` logical queries. Comparisons check complete typed row multisets, not just counts.
- Bounds: 10,000 dataset/result rows, 20,000 executions per script and 8 MiB serialized row results per script. Large reports should select a bounded cohort.

## Transactions and private callbacks

Each selected script opens one transaction per alias. A write script uses one alias only; comparison aliases are read-only. Programmatic `connect(def, { alias, timeoutMs, oracleCallTimeoutMs, signal })` may provide a trusted adapter for a private connection factory. It must return `execute(sql, params)`, `commit()`, `rollback()`, `close()`. The runner defines and checks transaction sequencing, but the trusted connector is responsible for enforcing transaction semantics. Never supply this connector from a request payload. Default drivers enforce the existing read-only modes where supported; SQL Server requires read-only account privileges for read-only execution.

The runner validates the entire plan before connecting, checks cancellation before/after each statement and before commit, and attempts rollback for assertion or execution failure. Cancellation is cooperative: no promise that a database driver can interrupt an already-running statement. Writes are **not atomic across scripts/databases**. The next script will not start after failure; earlier completed transactions remain committed. Commit uncertainty or rollback failure is explicitly marked `UNKNOWN`, not PASS.

The opt-in `onRawResult` receives one detached batch after all of the script's assertions, commit and close succeed:

```js
{ scriptId, steps: [{ alias, statementIndex, datasetIndex, rows, affected }] }
```

Indices are zero-based; the actual rows preserve supported native values. The public return value and optional `onResult(summary)` contain redacted rows, statement counts and bounded status only. A failed/cancelled script does not emit raw data; a sink failure after commit is reported FAIL with `transactionStatus: 'COMMITTED'`. No automatic write retry occurs. The report callback and raw sink belong to the owner-local orchestrator, which must decide what private memory is retained.

Use the standard public engine for Studio/MCP reporting. The trusted entrypoint is an embedding API, so a private orchestrator may retain its sanitized summary in a separate approved report integration. Do not include private context in public reports.
