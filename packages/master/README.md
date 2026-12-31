# Synora Master Studio

Orchestrate API, web, database and mobile tests with YAML workflows, data dependencies, a local execution queue and unified reports.

## Quick start

Requires Node.js 22.18 or later.

```sh
npm install --save-dev @synora-test/master
npx synora-master studio --project .
```

Open http://127.0.0.1:7736. Connect running test studios in `synora.master.json`, then create scenarios or start with the [example](examples/smoke.yml).

- [Configuration and workflow guide](docs/MASTER_GUIDE.md)
- [MCP authoring guide](docs/MCP_GUIDE.md)
- [Trusted project-local provider API](docs/PROVIDERS.md)
- [Project manifest example](examples/synora.master.json)

Use the CLI for repeatable automation: `npx synora-master run smoke.yml --project .`.

License: Apache-2.0 for framework-owned code. Third-party components retain their own licenses.

- [Reviewed workspace and local provider Studio](docs/REVIEWED_WORKSPACE.md)
