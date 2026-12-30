# Core runtime

Use `@synora-test/core/config` for validated project-local branding, `@synora-test/core/http` for loopback guards and path confinement, `@synora-test/core/run-store` for queue/history and `@synora-test/core/suite-meta` for owner/env metadata. `@synora-test/core/allure` writes safe result metadata and uses its pinned local Allure CLI. Never read secrets from branding or expose arbitrary project paths.

## Local provider boundary

The optional helper `@synora-test/core/local-provider` validates an explicitly
passed version-1 callback object in trusted owner-local JavaScript. For example:

```js
const { validateLocalProvider } = require('@synora-test/core/local-provider');
const callbacks = validateLocalProvider(
  { version: 1, capture(result) { /* keep data inside the trusted consumer */ } },
  { required: ['capture'] }
);
```

This validates callable data properties and returns a frozen callback table. It
does not load a module, grant trust to code already executing in the same process,
or authorize a network/database action. Each engine's own contract and controls
still apply. Never construct provider callbacks from JSON, YAML, HTTP arguments,
MCP requests or AI policy. Do not forward raw captures, credentials, private
context, or provider exception text to Studio/Allure/MCP outputs.


## Optional native Allure evidence (owner-local only)

By default Allure contains only sanitized structured execution metadata. Trusted
local JavaScript may explicitly opt in to screenshot PNG, WebM/MP4 recording and
ZIP trace attachments from a **dedicated, private capture directory**. Do not
expose this capability, the capture directory, or case `media` descriptors in
HTTP, MCP, suite YAML/JSON, AI policies or externally supplied result data.

```js
const fs = require('node:fs');
const {createLocalEvidence, writeAllure} = require('@synora-test/core/allure');
const evidence = createLocalEvidence({root: fs.realpathSync(captureDir)});
const cases = [{id: 'example', name: 'Example', status: 'passed', media: [
  {kind: 'screenshot', path: 'case-1.png'},
  {kind: 'video', path: 'case-1.webm'},
  {kind: 'trace', path: 'case-1.zip'}
]}];
writeAllure(reportRoot, runId, 'web', cases, {label: 'test'}, evidence);
```

`media` can be attached to either a case or a step. Without the in-process
capability returned by `createLocalEvidence`, descriptors are ignored. The
capture directory must already exist and have a canonical absolute path. Source
paths must be directory-relative (forward slash separators), with no traversal,
absolute paths, links, or hardlinks. Only matching kind, lowercase extension and
format signature are accepted. This is **not** content sanitization: the image,
recording or trace can contain personal data, credentials, cookies, private
network information and test inputs. The caller must exclude sensitive pages
and use approved non-sensitive data; never collect or publish credentials or
live customer data. Keep captures/results/generated HTML outside source control
and restrict owner-local filesystem permissions and access. Do not share
without reviewing the actual media.

Caps: 3 media per case/step, 32 per run, 8 MB per PNG, 32 MB per recording/ZIP,
64 MB total binary data per run (decimal bytes). Invalid, missing or over-budget
media is omitted without changing the test status or sanitized JSON attachments.
Copied files have generated names, private permissions and verified SHA-256
integrity in an owner-local media manifest. On generation, missing, modified,
unreferenced or wrong-type media fails closed rather than exporting unverified
files. The manifest is an integrity check, not protection against an owner who
controls the local filesystem.

Allure 3.34.1 single-file generation embeds media in its HTML, including video and
ZIP bytes. Reports can be substantially larger (base64 adds about one third,
plus report assets); retain the original sanitized report independently. The
HTML itself therefore contains the full evidence: treat it as private even
when there are no external links. PNG previews and WebM/MP4 players depend on
browser support; ZIP is a download, not an inline Playwright Trace Viewer. Use a
local offline trace viewer (e.g. the project's installed `playwright
show-trace <downloaded.zip>`) after reviewing the trace. Generation never invokes
a global CLI or downloads a viewer.
