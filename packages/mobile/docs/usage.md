# Mobile automation

## Project boundary

Install the package in a consumer project and pass `--project <directory>` (defaults to the current directory). The package contains only runtime code and UI. Keep device IDs, app package IDs, signing configuration, selectors, datasets, flows, secrets and reports in the consumer project. Exclude local configs and reports from Git.

```text
consumer/
  synora.config.json
  configs/devices.local.yml
  configs/environments.local.yml
  selectors/
  flows/
  suites/<environment>/
  data/<environment>/
  test-results/
```

The project supplies its own Appium installation/drivers (UiAutomator2 for Android, XCUITest for iOS), SDK tooling, connected test devices and iOS signing/provisioning when needed. Appium is bound to a local endpoint. For PDF rendering install Playwright Chromium: `npx playwright install chromium`.

Example `configs/devices.local.yml` (replace placeholders with the intended test device/app, and do not commit the completed file):

```yaml
version: 1
devices:
  example-android:
    platform: android
    udid: REPLACE_DEVICE
    appId: REPLACE_APPLICATION
    appiumUrl: http://127.0.0.1:4723
    systemPort: 8201
    noReset: true
    allowEvidence: false
    allowCaseRecording: false
    allowLiveView: false
```

Example `configs/environments.local.yml`:

```yaml
version: 1
environments:
  synthetic: {}
```

Example flow `flows/example.yml` (synthetic controls, not executable until configured against a test app):

```yaml
version: 1
id: example
name: Example screen
---
- assertVisible:
    accessibilityId: example-label
```

Use `npx synora-mobile validate example.yml --project .` to validate the flow, then `device-gate` and `run` with `--device example-android --env synthetic`. A suite can select one or more devices and a bounded parallelism; unique driver ports are required, and per-device leases prevent collisions. Use the local Studio to inspect device readiness, queue/run progress and report history. Wireless ADB pairing is local and requires explicit device-side pairing. Recorder and MCP are available as `record` and `mcp`.

## Project extensions and secrets

The standard CLI, Studio and MCP do not load organization-specific account catalogs or authentication profiles. These inputs are rejected before opening a session. For reviewed owner-local integrations, the [programmatic provider API](provider.md) offers scoped account, dataset, authentication and helper hooks. Use explicit lifecycle setup/teardown flows supplied by the project and environment references such as `\${SECRET:TEST_PASSWORD}`. Unknown helpers fail validation. An optional, explicitly requested, reviewed local plugin can register a helper:

```js
// helpers/example.cjs
module.exports = ({registerHelper, visible}) => {
  registerHelper('example.visible', async (context) => {
    if (!(await visible(context, {accessibilityId:'example-label'})).length)
      throw new Error('Expected label unavailable');
  });
};
```

Start with `npx synora-mobile studio --project . --plugin helpers/example.cjs`, or pass the same flag for CLI validation/execution. Plugins are trusted executable project code, not sandboxed; never load unreviewed code. Do not implement credential collection or automatic MFA in core. Helper-driven flows suppress automated evidence and are not approved for AI/recorder execution. Project-level branding comes from `synora.config.json`; do not embed enterprise details in package assets.

## Reports and security

HTML, PDF and Allure 3 are generated from local results. Each executed flow has a sanitized **Execution timeline** attachment (step start/stop, planned expectation, actual status and failure category). The timeline is diagnostic, not raw Appium trace or observed input values. Suite results aggregate individual testcase attachments and tag setup/teardown separately.

For a reviewed non-sensitive test-device workflow:

- In ignored `configs/devices.local.yml`, set `allowEvidence: true` for screenshots and independently set `allowCaseRecording: true` for native Appium screen recording (both are off unless opted in).
- In each reviewed flow header set `config: {caseEvidenceScreenRefs: [feature.ready]}` with a static selector catalog key uniquely identifying a business screen. Declare login/MFA/PIN controls with clear authentication names (e.g. `auth.password`). Review every transition: screen recordings can capture transient pixels between checks, so never enable video for flows that may reach sign-in or display private data.
- The Studio Evidence checkbox requests case capture; CLI `run` and `suite` accept `--case-evidence on|off` (default on, subject to local profile/flow policy). For approved cases a final screenshot is attempted for PASS or FAIL and video is stopped before driver teardown. Unknown screens, auth steps, suite setup/teardown, debug/AI replay, and private provider flows suppress capture. Markers are checked before and after steps; recordings are discarded if the screen leaves the reviewed scope. Explicit step screenshots are subject to the same screen guards.
- Android/iOS recording uses the driver when supported, no remote upload, up to 180 seconds, 24 MB/video and 8 MB/screenshot. A long case can produce a partial video; unsupported or failed media are marked unavailable without changing the testcase verdict. Allure's per-run media budget is bounded.

Use `npx synora-mobile allure <suite-run-id> --project .` to regenerate the local Allure HTML. Report data is local; no automatic upload. Never expose the local Studio port over a public interface. Test hardware/SDK setup is the consumer's responsibility.

## Optional Vysor Live View

Native Live View remains the default (local Android screenshots, iOS simulator or
active WDA MJPEG). Vysor is optional, not an Appium replacement, and is neither
installed nor redistributed by this package. Device Lab does not start a Vysor
server, enable sharing, or send device identifiers by default.

Set these **local** profile flags explicitly in the ignored
`configs/devices.local.yml` for an approved test device:

```yaml
devices:
  demo-android:
    # existing platform/udid/appId and driver-port settings remain required
    allowLiveView: true
    allowVysor: true                       # external generic URL, idle only
    allowVysorSyntheticIframe: false        # opt-in separately, Android USB synthetic only
```

In Device Lab select the device → Preview → Vysor (optional). **Mở Vysor Web /
Desktop** requests a fresh idle check, then presents the exact generic official
link; it does not send the profile or device serial. For iOS use the separately
installed Desktop application; direct browser USB iOS is not supported. The external
window is not managed by Synora: the operator must close it before opening
Recorder or running tests. The button does not reserve or control an external
Vysor window.

For a dedicated synthetic Android USB demo ONLY (no sensitive data, banking,
accounts, login, PIN or OTP screens), explicitly set `allowVysorSyntheticIframe:
true` as well. The separate confirmation discloses that the serial is passed
in the third-party Vysor iframe URL. The operator must approve browser WebUSB
permissions. The exact URL is generated from the existing stable device serial
only after obtaining **both** the local scheduler reservation and the shared
cross-process device/driver-port lease; unavailable, queued, leased, conflicting,
unconfigured, non-USB or iOS profiles are denied. The serial/URL/token are not
returned in normal inventory or history, or recorded. New enrolled profiles
never inherit Vysor permissions.

The inline frame is destroyed before the same page submits a new run and upon
tab/provider change, inventory/permission loss, competing queued work, or page
departure. Synora doesn't start Appium, run input or record evidence for the
iframe, and Native preview is unavailable for the same device while its inline
lease is held. A browser crash/network failure does not auto-expire the lease:
a suspended viewer might still exist. Close all Vysor windows and use
**Phục hồi lease Vysor** to confirm manual release on reload or after failure;
do not release while a viewer is open. An external viewer (another tab,
desktop app, or manually opened URL) and browser/OS USB ownership cannot be
controlled by Synora. Do not claim concurrent Vysor/Appium transport works until
a controlled physical-device PoC proves it. If iframe/WebUSB permissions or
connectivity fail, close the iframe, release the lease and use Native.

[Vysor official site and direct iframe example](https://www.vysor.io/) ·
[Web / Desktop support](https://docs.vysor.io/download.html) ·
[Desktop embedded Share viewer](https://docs.vysor.io/embedded-viewer.html) ·
[Pro feature licensing](https://docs.vysor.io/pro.html) ·
[Share security](https://docs.vysor.io/share.html)

Do not use Share All Devices or the desktop Vysor MCP in Synora by default.
Share introduces third-party signaling/relay and grants remote screen/input
access; Vysor Desktop MCP uses a secret endpoint, is not the web app, and is
not connected by this integration. Confirm vendor licensing before any further
distribution. For an offline Android-only high-frame-rate future provider,
[scrcpy](https://github.com/Genymobile/scrcpy) is Apache-2.0 and supports USB/TCP;
it is not bundled or implemented here. Appium remains the automation/locator,
queue, evidence, and reporting authority.
