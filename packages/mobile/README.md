# Synora Mobile

Local-first mobile automation and device studio for Android and iOS. Compose YAML cases, manage device sessions, execute suites in parallel, and inspect HTML, PDF and Allure reports.

Requires Node.js 22.18+ and an Appium-capable host.

```sh
npm install --save-dev @synora-test/mobile
npx synora-mobile doctor --project .
npx synora-mobile studio --project . --port 7737
```

[Setup and CLI](docs/usage.md) · [Owner-local provider API](docs/provider.md) · [Architecture and features](docs/architecture.md) · [AI/MCP authoring](docs/mcp.md) · [Shared Synora packages](../../README.md)

License: Apache-2.0 for framework-owned code. Third-party licenses and font notices are retained.
