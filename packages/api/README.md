# Synora API

Run and inspect Bruno API collections from a local testing studio. Supports environment and folder selection, iteration data, concurrent runs, an execution timeline, history, and HTML, Excel, PDF and Allure 3 reporting.

## Quick start

Requirements: Node.js 22.18+ and Bruno CLI 3.x.

```sh
npm install -D @synora-test/api @usebruno/cli
npx synora-api doctor --project .
npx synora-api studio --project . --port 7733
```

Open http://127.0.0.1:7733. Place existing Bruno collections in `automation/` or `collections/` under your own project directory.

[Configuration, usage and owner-local providers](docs/usage.md) · [MCP authoring](docs/mcp.md) · [Synora tools](../../README.md)
