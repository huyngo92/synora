# Repository and project layout

Framework and consumer projects are deliberately separate.

```text
synora/
├── .github/workflows/       # CI + protected npm release
├── packages/
│   ├── core/                # Runtime, branding config, reports
│   ├── studio/              # Shared Studio UI and reporting assets
│   ├── api/                 # Bruno API collections and runner
│   ├── web/                 # Playwright browser flows and recorder
│   ├── db/                  # SQL scripts, suite runner and DB adapters
│   ├── mobile/              # Appium flows, Device Lab, recorder
│   ├── master/              # Multi-tool scenario orchestration
│   └── mcp/                 # Unified stdio AI authoring gateway
├── docs/
│   ├── screenshots/         # Actual synthetic Studio screenshots
│   ├── architecture.md
│   ├── configuration.md
│   ├── studios.md
│   ├── structure.md
│   └── release.md
├── scripts/                 # Launch, screenshots, scan, package, release
├── tests/                   # Cross-Studio smoke tests
└── package.json             # npm workspaces
```

Each runner owns a CLI, stable Studio entrypoint `studio/index.js`, scoped `mcp/tools.js` provider, package manifest, engine implementation, tests and documentation. Engine-specific implementation folders remain optimized for the respective runtime; the shared gateway resolves each engine's public MCP export.

## Consumer workspace

```text
test-workspace/
├── api/                     # collections, environment variables
├── web/                     # flows, suite YAML, data
├── db/                      # SQL scripts, database suites and config
├── mobile/                  # flows, suites, locators and device config
├── master/                  # scenarios, adapter endpoints
└── package.json             # installed Synora packages
```

Each engine can also use a standalone project. See engine guides for exact required filenames and directory layout. Keep local credentials, test accounts and customer fixtures private; reports and generated files stay within the consuming project.

## Engine guide index

| Engine | Detailed usage | AI authoring |
|---|---|---|
| API | [Usage](../packages/api/docs/usage.md) | [MCP](../packages/api/docs/mcp.md) |
| Web | [Usage](../packages/web/docs/usage.md) | [MCP](../packages/web/docs/mcp.md) |
| DB | [Usage](../packages/db/docs/USAGE.md) | [MCP](../packages/db/docs/MCP_AUTHORING.md) |
| Mobile | [Usage](../packages/mobile/docs/usage.md) | [MCP](../packages/mobile/docs/mcp.md) |
| Master | [Usage](../packages/master/docs/MASTER_GUIDE.md) | [MCP](../packages/master/docs/MCP_GUIDE.md) |

[Gateway setup](../packages/mcp/docs/usage.md) · [Controlled trials](../packages/mcp/docs/ai-test-record.md) · [AI permission modes](../packages/mcp/docs/ai-modes.md) · [Studio gallery](screenshots/README.md) · [Release guide](release.md)
