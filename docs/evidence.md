# Allure 3 evidence and execution diagnostics

Allure groups test results by suite and testcase. Structured execution logs retain step status, duration, safe assertion outcomes and environment information. Media is separate, deliberately opt-in: it can contain sensitive application screens and browser traces may contain DOM and network information. Use only reviewed test environments and non-sensitive cases.

| Evidence | Web | Mobile |
|---|---|---|
| Final screenshot (passed/failed case) | PNG, approved local run | PNG, approved business screen |
| Screen recording | Playwright WebM, isolated case context | Appium MP4, supported device/driver |
| Execution trace | Playwright trace ZIP | Structured step execution timeline |
| Logs and environment | Sanitized structured JSON and safe labels | Sanitized timeline, environment and manual case reference |

## Enable evidence

- [Web CLI, Studio and Trace Viewer](../packages/web/docs/EVIDENCE.md). Review the test flow first; recording and tracing must not include authentication, personal data or sensitive pages. Shared browser contexts have different video lifetime semantics; see the Web guide.
- [Mobile CLI, Studio and recording policy](../packages/mobile/docs/usage.md). Enable the device profile and explicitly review the allowed screen references for each business flow. Auth/MFA, setup/teardown and private provider flows do not collect case media. Recordings depend on Appium platform/driver support; recording failure is not a test assertion failure.

In the Studio run history, open the Allure report and select a testcase. A case may have a final screenshot, recording and trace/timeline alongside steps, metadata and execution logs. Download a Web trace ZIP and open it locally using the bundled Playwright CLI (see Web guide); do not upload it to a hosted trace viewer. Missing, disabled, excluded or oversized media must not be presented as captured. Keep the original detailed report for debugging.

## Retention and sharing

Evidence and generated single-file HTML reports may contain confidential data. Store them in a private local results directory with access restricted to the test operator. Do not include evidence in source control, npm archives, public CI artifacts or external sharing. Review screenshots, recordings and traces before sharing internally. Apply local retention and periodically remove old runs. The framework does not automatically upload media. Capture must remain disabled in unreviewed automation and AI/MCP execution; local providers use separate reviewed evidence handling.

The release scanners reject common runtime recording, trace and attachment paths. Tests use synthetic pages and simulated mobile drivers; verify Appium recording support on the intended device before relying on it.
