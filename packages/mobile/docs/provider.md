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

For a standalone flow, `runFlow({provider, file, device, profile, environment, dataset, values, catalog})` uses the same scoped helper dispatch. The caller supplies any standalone authentication values explicitly in memory and the regular programmatic driver/lease options when needed. The suite form resolves its named dataset(s), selected account and authentication values before opening any session. Existing ordinary CLI/Studio/MCP behavior remains unchanged.

## Contract and safeguards

- Resolvers are synchronous and must return bounded plain string-keyed objects. The account resolver is responsible for validating the exact environment, role, core, requested opaque user, auth profile and fixture eligibility against the owner-local catalog. The engine additionally validates the selected-user format, rejects mismatches and prevents overrides to the bound account/dataset values. Use a 64-character hexadecimal binding fingerprint representing the account/fixture configuration revision; do not derive it from an exposed credential or embed credentials in it. If account and auth resolvers both run, their returned keys must not conflict.
- Helpers may provide an optional `validate(params, checkSelector)` and an async `execute(context, params)`. Selectors still pass the normal preflight. Run scripts can dispatch only helpers registered on the supplied provider; definitions never enter the shared registry. A prepared provider plan cannot be reused under another handle. Provider-backed plans cannot be prepared for AI/MCP replay. The provider is trusted local code, not a sandbox; it must check identity, use the supplied cancellation signal/deadline and handle credentials or MFA according to the project's approved test-account policy.
- `lifecycle.restartBefore` terminates and activates only the profile's app at the first owned flow in each device lane. `stopAfter` terminates the app in the final owned flow, after a failed setup or during cancellation of an owned flow. Existing explicit setup/teardown login flows remain authoritative. No additional session is opened solely for cleanup after cancellation in a gap. The app operations have an explicit timeout; an uncertain timed-out operation prevents a racing close/release and retains the lease for reviewed recovery.
- All provider-backed runner screenshots/video/attachments are suppressed, even when requested via standard evidence flags. `onOutcome` is an optional private reporting observer and receives only a frozen generic record: run ID, status, normalized failure category, step count and `media: 'suppressed'`. It cannot change the run result. Private business media requires a separately reviewed owner-local evidence process; no authentication state, UI hierarchy, passwords, codes or private fixture values are emitted into package reports.
- Errors from providers and drivers are normalized. Throw the exported `AssertionFailure` or `PreconditionUnavailable` from a reviewed helper to use an assertion failure or blocked-precondition verdict; arbitrary messages are not serialized. Do not use the API to bypass authentication, production restrictions or device authorization.

The programmatic provider path is tested with synthetic fake drivers and real suite/report logic. A private Studio integration and physical-device acceptance are separate consumer work; installing this package does not prove private flows or MFA compatibility.
