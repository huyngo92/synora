# Synora Database

Run SQL validation, reviewed transactional seed and comparison suites through a local Studio or CLI.

```sh
npm install -D @synora-test/db
npx synora-db doctor --project .
npx synora-db studio --project . --port 7735
```

For scoped owner-local execution, use `plan`, then `run` or `studio` with the exact approval digest; see the [reviewed provider contract](docs/PROVIDERS.md). Opaque procedures, DDL and explicit transaction statements require separate reviewed workflows.

Configure Oracle, SQL Server or PostgreSQL connections in your own project using environment variables. Select scripts from suites, inspect progress, and export HTML, PDF, Excel and Allure 3 reports.

[Usage guide](docs/USAGE.md) · [Configuration and suite reference](docs/CONFIGURATION.md) · [AI/MCP authoring](docs/MCP_AUTHORING.md) · Node.js ≥ 22.18

- [Owner-local providers](docs/PROVIDERS.md)
