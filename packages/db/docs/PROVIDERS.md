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


## Registered owner-local reviewed mode (CLI and Studio)

Launch through the package rather than a consumer-owned runner. The reviewed
mode is explicit: supply the project, suite, nonempty scope and optional
owner-local module/key at startup. No automatic legacy or generic fallback.

```json
{
  "environment": "qa-demo",
  "scriptIds": ["check.sql"],
  "writeScripts": [],
  "assertions": {"check.sql": [1]}
}
```

IDs are relative to `scripts/` and must be listed in suite execution order.
Unknown scope fields, missing/empty/duplicate IDs, unknown IDs, invalid binds
or unsupported transaction syntax fail before connecting. For a reviewed
write, declare the exact `writeScripts` and per-statement count assertions
with read-before, DML, read-after on one authorized connection. No opaque
procedures, DDL, self-commit, explicit transaction control or unscoped
update/delete. SQL screening is not a database security boundary: use
approved test-only, least-privilege credentials.

```sh
synora-db plan --project /path/to/local/project --suite reviewed.yml --scope /path/to/scope.json
synora-db run --project /path/to/local/project --suite reviewed.yml --scope /path/to/scope.json --approval <digest>
synora-db studio --project /path/to/local/project --suite reviewed.yml --scope /path/to/scope.json --approval <digest> --port 7735
```

The package may use its native drivers or an explicitly registered
owner-local CommonJS module. Add **both** `--provider /path/to/provider.cjs`
and `--provider-key demo-provider` to plan and run/studio. Example contract
(showing synthetic driver only; the actual credentials/driver/mapping stay
in your private consumer):

```js
module.exports = {
  version: 1,
  key: 'demo-provider',
  async connect(def, ctx) {
    // Honor ctx.alias, ctx.signal, timeouts and def.allowWrite.
    // Own one transaction, do not auto-commit or retry writes.
    return {
      async execute(sql, params) { return { rows: [{ id: 1 }] }; },
      async commit() {},
      async rollback() {},
      async close() {},
    };
  },
  async onSuiteRaw(captures) {
    // Optional local private sink; not returned to Studio/MCP/report.
  },
  async onResult(normalized) {
    // Optional redacted counts/status callback.
  }
};
```

The offline plan does not load the module. The approval binds the native
trusted plan (project, suite, environment, ordered scripts, SQL, datasets,
assertions, target identity) plus provider key, canonical module path and
module file hash. Registration loads only after exact approval, validates
the key and exposes no local module path/key in outputs. Re-review on any
change. This is owner-controlled trusted Node code, **not a sandbox**;
dependencies and external configuration read by the module remain the
operator's responsibility and are not independently hash-bound. The
module must faithfully enforce mapped aliases, transaction ownership,
cancellation and cleanup. The package cannot verify privileges of the
actual database or arbitrary provider code.

Programmatic API: `planReviewedSuite({project,suite,scope,providerFile?,providerKey?})`
then `createReviewedSession({...sameInput,approval:{version:1,digest}})`.
The returned immutable session has `run({signal?,before?,onResult?})` and
can be passed as `studio(project,{reviewedSession})`. No provider module
loading, key, scope, dataset override or approval is accepted from HTTP/MCP.
The Studio shows only the approved suite/scripts; all visible selected IDs
means that exact scope. A partial/unknown selection requires a separate
review. Dataset/suite editing and AI Full are disabled in this mode.
A changed input at run time fails closed before connecting, even for a queued run.

Package history/HTML/XLSX/Allure are stored in the local project
`.synora/db/reports`; only normalized result metadata and counts are
recorded. Avoid concurrent CLI and Studio writers to the same report
directory. Raw row snapshots, if requested, are bounded and released only
to the private provider callback after the entire selected suite commits
and closes successfully. A post-commit sink failure is a failed verdict
with transaction status COMMITTED, not rollback or permission to retry.
Different scripts' commits are not one atomic multi-script transaction.
No automatic retries or fallback are performed.

Existing generic native mode remains an independent explicit workflow;
generic `allowWrite:true` is limited to transactional DML and does not
accept opaque procedures, DDL or transaction control. It is not equivalent
to an exact owner-local review. Use the reviewed mode when exact reviewed
scope and transaction assertions are required.
