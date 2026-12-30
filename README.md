# Synora Testing Framework

**One local testing workspace for web, API, databases, mobile and cross-tool automation.** Author tests with AI using MCP, review them in focused Studios, then run and investigate results with HTML, PDF and Allure reports.

| Package | Engine | Guide |
|---|---|---|
| `@synora-test/web` | Playwright browser automation | [Web](packages/web/docs/usage.md) |
| `@synora-test/api` | Bruno API collections | [API](packages/api/docs/usage.md) |
| `@synora-test/db` | Oracle, PostgreSQL, SQL Server | [DB](packages/db/docs/USAGE.md) |
| `@synora-test/mobile` | Appium Android/iOS | [Mobile](packages/mobile/docs/usage.md) |
| `@synora-test/master` | Cross-tool orchestration | [Master](packages/master/docs/MASTER_GUIDE.md) |
| `@synora-test/mcp` | AI-assisted test authoring | [MCP](packages/mcp/docs/usage.md) |
| `@synora-test/core` · `@synora-test/studio` | Shared runtime, UI, reporting | [Architecture](docs/architecture.md) |

![Web Studio](docs/screenshots/web-studio.png)

[Explore all five Studios →](docs/screenshots/README.md)

## Quick start

After packages are published, install the engine you need:
```sh
npm install -D @synora-test/web
npx synora-web install chromium
npx synora-web studio --project .
```

For a local source preview:
```sh
npm ci --ignore-scripts
npm run build
npm run studio:all -- --demo
# Or preserve a private local starter workspace for later editing:
npm run studio:web
```

Add AI-assisted authoring via `@synora-test/mcp`. Local MCP is read-only by default; opt into writing reviewed test assets. See the [client setup](packages/mcp/docs/usage.md) and the opt-in [AI Test & Record controls](packages/mcp/docs/ai-test-record.md), plus [Planned, Approved and Full Access modes](packages/mcp/docs/ai-modes.md).

[Allure evidence and trace](docs/evidence.md) · [Project-local providers](docs/providers.md) · [Project structure](docs/structure.md) · [Configuration](docs/configuration.md) · [Studio launch](docs/studios.md) · [GitHub/npm release](docs/release.md)

Keep credentials, environments and organization-specific data in your own test project. Local release candidates until published.

## License

Framework-owned code is licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) and the bundled components’ original license files and third-party notices.
