# Database Studio guide

## What you can do

- Discover project-local YAML suites, view ownership and environment tags, and choose a subset of SQL/JSON comparison scripts.
- Use paired CSV or flat JSON array files to parameterize test data without modifying engine source.
- Validate SQL with configurable row-count assertions. Compare result sets from different explicitly configured database aliases.
- Inspect active script progress, queue, durations, result counts, and failure categories. Debug mode pauses between scripts.
- Export suite reports through HTML, Excel, PDF and Allure 3. Sensitive raw rows, SQL, secrets and driver diagnostics are deliberately not persisted.
- Use the optional MCP stdio gateway for AI-assisted static authoring, with file write access opt-in and no database execution tools.

## Project and package layout

```
consumer-project/
├── synora.config.json       # optional project brand
├── synora.db.json           # alias/driver/env-var mappings (no passwords)
├── scripts/
│   └── smoke/
│       ├── lookup.sql
│       └── lookup.data.json # optional paired dataset; use .csv instead if preferred
├── suites/
│   └── test/
│       └── smoke.yml        # owner, env and ordered script paths
└── .synora/
    └── db/
        └── reports/        # generated local history, logs and reports; git-ignore

@synora-test/db/
├── bin/synora-db.js         # CLI entry point
├── studio/index.js         # Studio entry point
├── src/
│   ├── project.js          # safe project discovery and suite metadata
│   ├── engine.js           # parsing, selection, execution and assertions
│   ├── drivers.js          # Oracle, Postgres and SQL Server adapters
│   ├── report.js           # suite report generation
│   ├── studio.js           # loopback HTTP server and queue
│   └── public/runner.html  # shared Legacy Studio shell
├── mcp/tools.js            # scoped AI authoring definitions
└── docs/                   # configuration and authoring reference
```

## Setup and run

1. Install Node.js ≥ 22.18 and the npm package `@synora-test/db`. Install your required optional DB driver if it is not available.
2. Create a consumer project with explicit aliases and environment variable mappings as described in [Configuration](CONFIGURATION.md). Use different aliases (or separate projects) for distinct test environments; suite tags are metadata, not automatic credential switching.
3. Create one SQL file per logical test; where possible specify the expected row count. Use paired data for repeated input variants. Keep suite entries ordered and declare ownership.
4. Run `npx synora-db doctor --project .` for an offline config/discovery check. The command checks whether environment variables are present without printing their values; it does not test database connectivity.
5. Launch `npx synora-db studio --project . --port 7735`. Open the local URL printed in the terminal.
6. Select a suite, choose the scripts to run, then start the run or choose Debug. A queued run begins when the existing run completes. In Debug, Next resumes the next script, and Continue all disables subsequent pauses.
7. Open History for the run result. Select HTML, Excel, PDF or Allure 3. A local Chrome/Chromium installation is required for direct PDF generation; the HTML print option is the fallback.
8. Confirm a test has completed successfully before relying on its assertions. An execution-only script that lacks an assertion verifies execution, not business correctness.

## CLI quick reference

| Command | Behavior |
| --- | --- |
| `synora-db doctor --project .` | Offline project and environment-readiness check |
| `synora-db studio --project . --port 7735` | Local Studio |
| `synora-db run --project . --suite test/smoke.yml` | Run all enabled scripts in one suite from the terminal |
| `synora-db run --project . --suite test/smoke.yml --scripts smoke/lookup.sql` | Run the exact requested script subset |

The terminal run prints concise status; use Studio to maintain report/history artifacts. Runtime master variables are not injected into SQL; use the explicit dataset and connection mapping instead.

## Safety and recovery

A conservative read-only guard is enabled by default. To author write SQL, mark the target alias `allowWrite: true` only for a dedicated test account after reviewing the scripts and target environment. SQL authoring and static validation never authorize execution. Database privilege grants remain the actual security boundary.

One active suite is supported per Studio. Sequential execution protects shared test fixtures from racing with other suites. A queued run can be cancelled immediately; an active run stops at the next safe SQL boundary. The runner manages transactions per script and attempts rollback on failure; database-specific DDL and cross-database behavior are not universally atomic. Avoid unreviewed stored procedures and explicit transaction control. Use reviewed static SQL, not arbitrary generated queries.

If a driver or connection is unavailable, inspect local driver installation and secure env setup. If reports are missing, verify the local browser for PDF and pinned Allure CLI for Allure 3. Do not copy unredacted database result output, environment files, or credentials into issue reports.

For explicitly reviewed owner-local orchestration, see [Database providers](PROVIDERS.md). The programmatic trusted path is not exposed in Studio or MCP.
