# Owner-local Mobile provider

The package runs generic YAML. A **trusted consumer's own JavaScript** may opt into a versioned project-local integration through `@synora-test/mobile/provider`. The caller imports its reviewed code and keeps it outside the public npm package. Synora never imports arbitrary modules named in a suite, JSON configuration, HTTP request, MCP input or AI draft. A provider handle is an opaque in-process capability, not a serializable token.

Set `SYNORA_PROJECT_ROOT` to the consumer project **before importing** the package, or launch your JavaScript with that project as the current directory. Device profiles, selectors, suites and lifecycle YAML are still local to that project. An Appium server/drivers must be available as usual.

## Programmatic execution

Illustrative synthetic adapter (replace the hooks with your own reviewed local implementation; do not embed secrets in source or suite YAML):

```js
const { createHash } = require('node:crypto');
const { createMobileProvider, runSuite, AssertionFailure, visible } =
  require('@synora-test/mobile/provider');

const demoId = 'user-' + 'a'.repeat(32); // synthetic opaque account ID
const provider = createMobileProvider({
  resolveDataset({ environment, id }) {
    if (environment !== 'synthetic' || id !== 'demo') throw Error('Denied');
    return { FIXTURE: 'approved-synthetic-input' };
  },
  resolveAccount({ environment, account, requestedUser, authProfile, datasets }) {
    if (environment !== 'synthetic' || account.role !== 'TESTER' ||
        account.core !== 'sample' || requestedUser !== demoId ||
        authProfile !== 'demo-auth' || datasets.some(d => d.id !== 'demo')) {
      throw Error('Denied');
    }
    // Resolve an exact account and validate its fixture ownership locally.
    return {
      id: demoId,
      bindingFingerprint: createHash('sha256').update('synthetic-binding-v1').digest('hex'),
      values: { ACCOUNT_LABEL: 'synthetic-test-account' }
    };
  },
  resolveAuthProfile({ environment, authProfile, accountId }) {
    if (environment !== 'synthetic' || authProfile !== 'demo-auth' ||
        accountId !== demoId || !process.env.DEMO_TEST_PASSWORD) throw Error('Denied');
    return { PRIVATE_TEST_PASSWORD: process.env.DEMO_TEST_PASSWORD };
  },
  helpers: {
    'project.verifiedLabel': {
      async execute(context) {
        const matches = await visible(context, { accessibilityId: 'example-label' });
        if (matches.length !== 1) throw new AssertionFailure('Label mismatch');
      }
    }
    // Supply reviewed login/logout helpers or explicit lifecycle flows in the consumer.
  },
  lifecycle: { restartBefore: true, stopAfter: true, timeoutMs: 30000 },
  onOutcome(outcome) {
    // Safe normalized verdict only. Optional private reporting integration.
    console.log(outcome.runId, outcome.status, outcome.media);
  }
});

runSuite('suites/synthetic/reviewed.yml', {
  provider,
  selectedUser: demoId,
  device: 'example-android',
  dataset: 'demo'
}).then(result => console.log(result.status)).catch(() => {
  process.exitCode = 1;
});
```

For a standalone flow, `runFlow({provider, file, device, profile, environment, dataset, values, catalog})` uses the same scoped helper dispatch. The caller supplies any standalone authentication values explicitly in memory and the regular programmatic driver/lease options when needed. The suite form resolves its named dataset(s), selected account and authentication values before opening any session. Existing ordinary CLI/Studio/MCP behavior remains unchanged. The explicit owner-local launchers below use the same package engine.

## Contract and safeguards

- Resolvers are synchronous and must return bounded plain string-keyed objects. The account resolver is responsible for validating the exact environment, role, core, requested opaque user, auth profile and fixture eligibility against the owner-local catalog. The engine additionally validates the selected-user format, rejects mismatches and prevents overrides to the bound account/dataset values. Use a 64-character hexadecimal binding fingerprint representing the account/fixture configuration revision; do not derive it from an exposed credential or embed credentials in it. If account and auth resolvers both run, their returned keys must not conflict.
- Helpers may provide an optional `validate(params, checkSelector)` and an async `execute(context, params)`. Selectors still pass the normal preflight. Run scripts can dispatch only helpers registered on the supplied provider; definitions never enter the shared registry. A prepared provider plan cannot be reused under another handle or changed profile. Extended provider capabilities require explicit target review; default Appium, provider CLI and provider Studio refuse handles without it. Provider-backed plans cannot be prepared for AI/MCP replay. The provider is trusted local code, not a sandbox; it must check identity, use the supplied cancellation signal/deadline and handle credentials or MFA according to the project's approved test-account policy.
- `lifecycle.restartBefore` terminates and activates only the profile's app at the first owned flow in each device lane. `stopAfter` terminates the app in the final owned flow, after a failed setup or during cancellation of an owned flow. Existing explicit setup/teardown login flows remain authoritative. No additional session is opened solely for cleanup after cancellation in a gap. The app operations have an explicit timeout; an uncertain timed-out operation prevents a racing close/release and retains the lease for reviewed recovery.
- Provider-backed media is suppressed by default. A separately opted-in screenshot-only business-screen guard can enable safe final screenshots as described below. Provider video, auth screens, raw input/selector evidence and interactive preview remain suppressed. `onOutcome` is an optional private reporting observer and receives only a frozen generic record: run ID, status, normalized failure category, step count and `media: 'suppressed' or 'reviewed-screenshot'`. It cannot change the run result. Private business media requires a separately reviewed owner-local evidence process; no authentication state, UI hierarchy, passwords, codes or private fixture values are emitted into package reports.
- Errors from providers and drivers are normalized. Throw the exported `AssertionFailure` or `PreconditionUnavailable` from a reviewed helper to use an assertion failure or blocked-precondition verdict; arbitrary messages are not serialized. Do not use the API to bypass authentication, production restrictions or device authorization.

The programmatic provider path is tested with synthetic fake drivers and real suite/report logic. The generic provider CLI/Studio extension is also tested with synthetic drivers. Private physical-device acceptance is separate consumer work; installing this package does not prove private flows or MFA compatibility.


## Thin owner-local launchers

Instantiate a reviewed handle from local configuration, not suite JSON, a URL,
environment module path, MCP or an HTTP payload. Then use package-owned CLI and
Studio rather than copying their source:

```js
const { createMobileProvider, runMobileCli, startMobileStudio } =
  require('@synora-test/mobile/provider');

// Example only: use your separately reviewed exact profile/config values.
// Compare all parsed profile properties against the reviewed immutable record.
const provider = createMobileProvider({
  reviewTarget({ device, environment, profile }) {
    return device === 'example-device' && environment === 'synthetic' &&
      profile.platform === 'android' && profile.udid === 'synthetic-device' &&
      profile.appId === 'example.fixture.app' &&
      profile.appiumUrl === 'http://127.0.0.1:17737' &&
      profile.systemPort === 18201 && profile.noReset === true &&
      !profile.app && !profile.appActivity;
  },
  // resolveDataset / resolveAccount / resolveAuthProfile / helpers as above.
  lifecycle: {
    restartBefore: true,
    stopAfter: true,
    timeoutMs: 30000,
    // Optional, only in an explicit setup flow and once under the same lease.
    allowSessionReplacement: true,
    async verifyAuthenticated(context) {
      // Return true only after positive local verification of the intended session.
      return false; // illustrative fail-closed default
    },
    async verifyLoggedOut(context) {
      // Return true only after positive verification of the unauthenticated screen.
      return false;
    }
  },
  listAccounts({ environment, role, core }) {
    return []; // opaque IDs, ready boolean, optional datasetIds; no secrets/raw labels
  }
});
// CLI wrapper:
runMobileCli(process.argv.slice(2), provider)
  .then(code => { if (code !== undefined) process.exitCode = code; })
  .catch(() => { process.exitCode = 2; });
// OR Studio launcher (not both):
// startMobileStudio(7737, { provider });
```

- CLI wrapper allows only `validate`, `run`, `suite`, `studio`, `help`;
  no global plugin, raw overrides, AI/MCP or admin commands. Studio uses an injected
  handle, not an HTTP-selectable provider; `createMobileStudio({provider})` returns
  the Express app for owner-local testing. Account menu exposes opaque IDs and
  ordinal display labels only; the reviewed account resolver still verifies eligibility.
- A reviewed account-bound suite requires explicit lifecycle setup/teardown and
  both verifier callbacks. A helper may call `await context.replaceSession()` in
  setup exactly once; the package closes the current session, opens the same
  reviewed target and rebinds the helper facade while retaining the lease. It
  never automatically retries login, submits codes or replaces another device.
  Initial session creation, close, replacement and lifecycle verification are
  bounded. Timeout/ambiguous cleanup retains lease and blocks later device work.
  Set timeout with due regard to the actual device driver's startup budget.
- `evidence.verifyBusinessScreen(context)` is an optional read-only local callback.
  The flow must separately declare static reviewed `caseEvidenceScreenRefs`;
  no auth/secret, unknown helper, raw coordinate/selector, unreviewed text or
  app-launch/stop steps. Verify positive business screen and absence of auth before
  and after capture. Screenshot is omitted on unknown or changed screen. Provider
  **continuous video remains blocked** because a transient auth screen could appear
  between checks. The provider Studio also denies recorder, native frame/mirroring,
  raw device log and AI Full endpoints; use separate reviewed generic synthetic
  recorder/MCP workflows. Do not export or upload private evidence.
- Every newly created report owns exclusive run ID, immutable `engine.json`
  and engine version/mode in JSON/HTML/Allure. Old reports have unknown provenance;
  no backfill or overwrite. Neither profile hashes nor device/account credentials
  are written to this provenance.

## Consumer acceptance checklist

Keep only local profiles, data/catalog, selectors, suite/manual mappings and
reviewed app-specific auth/business callbacks in the consumer. No generic engine,
driver, Studio HTTP server or reporter copies required. Before replacing a native
business runner, explicitly verify exact Android/iOS target, app restart, login
including MFA/PIN, session replacement, known business screen and assertion,
logout, app stop, lease cleanup, and PASS/FAIL evidence on an approved test
device/account. Synthetic tests validate orchestration, not actual authentication.
Native continuous private video and app-specific selector/auth behavior remain
unverified. No silent fallback to a legacy engine.
