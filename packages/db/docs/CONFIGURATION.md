# Database Studio configuration

The npm package contains the engine and UI only. Keep all connections, SQL, data, suites, and optional studio branding in your consumer project, outside the package. Never commit credentials or generated results.

```
project/
  synora.db.json
  synora.config.json
  scripts/
    demo.sql
    demo.data.json
  suites/
    smoke.yml
  .synora/db/reports/
```

Example config:

```json
{
  "defaultConnection": "sample",
  "connections": {
    "sample": {
      "driver": "postgres",
      "env": {
        "host": "DB_HOST", "port": "DB_PORT", "database": "DB_NAME",
        "user": "DB_USER", "password": "DB_PASSWORD"
      },
      "options": {"ssl": true}
    }
  }
}
```

Oracle uses environment mappings `user`, `password`, `connectString`. SQL Server uses `host`, `port`, `database`, `user`, `password`; encrypted connections require a trusted server certificate. Install the optional driver for the required database. Drivers must be compatible with the local system.

Supply env vars securely before opening the Studio. There is no automatic .env import or implicit internal connection alias. The default policy permits conservative SELECT statements only. For writes, explicitly set `allowWrite: true` on the chosen alias and use a least-privilege isolated database account. The client-side filter is not a security boundary: enforce permissions at the database. The runner commits after successful script execution and rolls back on error; DDL or SQL-internal transaction controls may have separate database semantics. Cross-database changes are not atomic. Explicit outer transaction control is rejected; use the runner transaction. Cancellation stops at the next safe boundary, not necessarily immediately. One active suite at a time avoids shared test-data races.

Suite example:

```yaml
name: Smoke SQL
env: [test]
owner: QA
scripts:
  - path: scripts/demo.sql
    db: sample
    expectedRows: 1
```

SQL example: `SELECT '{{label}}' AS label;`; pair with a flat JSON array `[{"label":"demo"}]` or CSV. A `data:` path can override the paired file location. Quoted placeholders escape apostrophes; bare substitutions accept numeric/null values only. Use reviewed static SQL exclusively. Optional `-- @db: sample` fallback, `-- @timeout-ms: 60000` statement configuration, and `expectedRows` count assertion are supported. Without explicit assertions, execution success alone is reported. Oracle anonymous blocks must end in slash for multiple blocks; avoid unsupported vendor scripts and use one statement per file when uncertain. JSON comparisons accept `test_cases:[{"validation_query":{"sourceAlias":"SELECT ...","targetAlias":"SELECT ..."}}]`; compare complete rows using consistent aliases/types. Legacy custom comparisons may need adaptation.

```sh
npx synora-db doctor --project .
npx synora-db run --project . --suite smoke.yml
npx synora-db run --project . --suite smoke.yml --scripts demo.sql
npx synora-db studio --project . --port 7735
```

Studio runs persist queue, status, logs and reports locally. Debug pauses between scripts. Data edits are limited to suite-declared files. Reports include counts, duration, status, and sanitized statement evidence, never raw SQL, row payloads, driver errors or credentials. PDF uses local browser support, with an offline Print/Save PDF fallback. Allure uses the pinned local dependency. No remote service, background network calls or default database configuration.

### Explicit bind parameters and Oracle call budgets

When a dataset is intended as driver bind parameters (instead of string interpolation), opt in per script. For PostgreSQL, declare parameter order explicitly rather than relying on object property order:

```yaml
scripts:
  - path: scripts/lookup.sql
    db: sample
    binding:
      mode: positional
      order: [lookupId]
    expectedRows: 1
```

The SQL uses `$1`; the JSON/CSV dataset must contain `lookupId`. For Oracle (`:lookupId`) or SQL Server (`@lookupId`), use `binding: {mode: named}` and ensure the dataset fields exactly match the named bind parameters. Binds are passed to the driver without interpolating values. Do not combine binding and `{{template}}` placeholders within a script. Data and binds are still excluded from reports. Oracle scripts may declare `-- @oracle-call-timeout-ms: 50000` with a script timeout at least 30 seconds longer (e.g. `-- @timeout-ms: 90000`). This controls the Oracle round-trip timeout; it is not a hard wall-clock suite timeout. Cancellation checks before commit; it does not create a guarantee of atomicity if multiple database transactions are already committing.

Migration checklist: copy your approved suite and script files separately, configure explicit connection aliases, check the SQL dialect and template syntax, review database permissions, and run a safe non-production smoke suite before enabling seeded tests. Do not place consumer assets in npm packages.
