# Project-local runtime providers

Use the normal Studio, CLI and MCP paths for ordinary, portable tests. The programmatic provider APIs are an explicit extension point for an owner-controlled Node.js application that needs private adapters, authenticated sessions, raw response bindings or custom reports. They are not a remote plugin loader.

| Engine | Entry point | Private capability |
|---|---|---|
| API | `discoverCollections`, `runCollection` | Reviewed request-level response capture and normalized report callback |
| Web | `createWebProvider`, `runTrustedFlow` | Hash-reviewed flow, selected inputs/captures, optional local browser-session setup |
| DB | `planTrustedSuite`, `runTrustedSuite` | Reviewed bind datasets, single-connection transactions, assertions and private result sink |
| Mobile | `@synora-test/mobile/provider` | Scoped account, dataset, authentication and helper callbacks; bounded app lifecycle |
| Master | `buildProviderPlan`, `runWithProviders` | Reviewed named child adapters and precise in-memory capture bindings |
| Core | `validateLocalProvider` | Optional common validation for versioned callback objects |

## Safety model

- Keep callbacks and approval manifests in the consuming project, outside this public framework. The owner imports reviewed code explicitly. Configurations and remote requests never nominate arbitrary module paths, callback implementations or trusted-provider instances.
- Require exact reviewed scopes before execution. Bind private data to the intended test environment, account, fixture and operation. A provider is trusted code, not a JavaScript sandbox; do not execute unreviewed code.
- Keep raw inputs, rows, API response bodies, credentials and capture values in memory. Report only normalized status and approved safe metadata. Never send raw context to Studio, MCP or Allure for convenience. Use separate locally controlled evidence/report processes if needed.
- Do not promote tentative capture values to downstream steps until the entire relevant operation has passed. API callbacks may run before final reporting completes; DB callbacks are per successful committed script, not an all-suite transaction.
- Cancellation or uncertainty blocks further dispatch. DB writes require explicit review, count assertions and a single writable connection per script; cross-database atomic changes and opaque stored procedural programs are not supported by this path. Never claim a rollback after a commit.
- Mobile provider mode suppresses raw evidence and video, and suppresses screenshots unless an owner-reviewed business-screen callback explicitly approves capture on the exact reviewed target. A fake-driver acceptance test does not establish physical-device or authentication compatibility.
- Planned, Approved and Full Access MCP modes retain their own policies and never permit private-provider activation via serialized arguments.

## Local bootstrap surfaces (candidate)

These extension points supplement, not replace, the engine-specific scopes above.
The host selects a local extension explicitly; serialized requests cannot load a
provider or grant it authority. Exact package versions must be pinned after the
reviewed release is available.

| Host | Owner-local extension | Explicit boundary |
|---|---|---|
| API | CLI/Studio local report extension | Normalized Excel output; raw responses remain only in reviewed programmatic `runCollection`. |
| Web | CLI/Studio named local pre-steps and report extension | Reviewed local functions; strict TLS; no arbitrary script path from suite input. |
| DB | Reviewed plan/session APIs and CLI/Studio scope approval | Exact selected scripts, bind/write policy, provider identity and file digest; no remote provider loader or opaque procedure auto-approval. |
| Mobile | SDK CLI/Studio with in-process provider handle | Explicit exact target review, owner-owned auth/data callbacks and bounded lifecycle. Evidence is limited to approved safe screenshots; no physical-device parity inferred. |
| Master | SDK file plan/run and reviewed Studio | Digest-reviewed saved scenarios, exact nonempty step selections and named callbacks; unsupported actions fail closed. |

An installed SDK and successful fixture run are not authorization or proof that
private workloads have migrated. Keep existing project artifacts and explicit
rollback until independent acceptance validates each mapped workload.

## Guides

- [API execution and response provider](../packages/api/docs/usage.md)
- [Web trusted flow](../packages/web/docs/provider.md)
- [DB reviewed transactions and result provider](../packages/db/docs/PROVIDERS.md)
- [Mobile scoped provider](../packages/mobile/docs/provider.md)
- [Master orchestrator](../packages/master/docs/PROVIDERS.md)
- [Core runtime boundary](../packages/core/docs/runtime.md)
- [MCP modes](../packages/mcp/docs/usage.md)

## Adoption sequence

1. Review the consuming project's existing adapter contracts. Preserve its configuration, test data, environment restrictions, reporting and authentication.
2. Implement a separate local adapter package or entry point. Begin with synthetic fixtures and a fake service/driver; pin package versions exactly only after publishing the reviewed release.
3. Verify that private API and DB values can pass into the next step without entering the public report. Verify wrong account, changed scenario/dataset, transaction failure, missing fixture and cancellation behavior.
4. Run an authorized test-environment smoke with a small scope before switching the default runner. Keep rollback to the existing runner until feature and evidence parity is established.

The provider APIs are a compatibility foundation, not a claim that an arbitrary legacy project is already migrated.
