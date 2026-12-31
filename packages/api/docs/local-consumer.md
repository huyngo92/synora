# Thin API project

Keep collections, environments and a private extension in your project. Install the API package and an approved Bruno CLI. No Studio source or copied runner is required.

```sh
synora-api list --project .
synora-api studio --project . --port 7733
synora-api run --project . --collection-id <canonical-id> --environment qa
```

Optional flags: `--task-filter`, `--data-file`, `--iteration-count`, `--parallel true|false`. Use the canonical collection ID printed by list. A direct run stores normalized JSON, HTML, Excel and Allure under `test-results/direct/<run-id>`; exit code zero requires real successful request results. Studio retains its own run history.

For a reviewed local Excel format, pass `--local-extension /absolute/path/adapter.cjs` when starting Studio or direct run. The module is trusted executable code, selected explicitly by the operator and never loaded from project JSON, HTTP or MCP:

```js
module.exports = {
  version: 1,
  async excel(stagedFile, normalizedReport, metadata) {
    // Write an .xlsx workbook to stagedFile using approved local formatting.
  }
};
```

The adapter sees normalized request verdicts only, not raw request bodies, responses, headers or secrets. The package checks the staged workbook and falls back to standard Excel if the extension fails. Raw captures require the separate in-process `runCollection` response-provider contract, with exact request paths and successful complete execution; never expose them via a browser or HTTP request.

TLS verification cannot be disabled. Configure your approved CA using the platform/Node certificate trust configuration. Keep credentials, environment files containing secrets, data and local adapters out of public repositories.
