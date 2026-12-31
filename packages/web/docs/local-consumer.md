# Thin Web project

Install the Web package, then retain only project flows, suite files, private data and optional owner-local extensions.

```sh
synora-web install chromium
synora-web studio --project . --port 7734
synora-web suite flows/suites/smoke.yml
```

TLS verification stays enabled for run, suite, codegen and Studio. Configure approved CA trust instead; `--insecure`, insecure suite configuration and disabled Node TLS are rejected. Empty suites or missing requested flows cannot pass.

For a reviewed local fixture-setup or Excel formatting hook, explicitly start Studio or the suite with `--local-extension /absolute/path/adapter.cjs`. Do not add this path to untrusted project JSON or HTTP requests. Example owner-local contract:

```js
module.exports = {
  version: 1,
  preSteps: { prepareFixture: async ({project, suiteFile}) => {
    // Prepare approved local synthetic data.
  }},
  async excel(stagedFile, normalizedReport, metadata) {
    // Write an .xlsx workbook to stagedFile.
  }
};
```

Use `preStep: prepareFixture` at suite top level. Arbitrary script paths/commands in preStep are rejected, and a failed hook stops execution. Studio Excel receives only indexed case/step verdicts and durations, never raw variables, messages or media. Invalid extension workbooks fall back to standard Excel. The direct suite command invokes the named preStep; the Excel callback is used by Studio export. AI Full cannot invoke a preStep or supply an extension path.

Ordinary CLI and Studio report diagnostics omit resolved step arguments and raw error messages. Screenshots, trace, video and live view can contain sensitive material and remain operator-controlled. Established local in-process trusted providers are separate from HTTP/MCP report data.
