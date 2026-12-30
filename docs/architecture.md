# Architecture

This npm workspace contains independent runner packages backed by `@synora-test/core` and `@synora-test/studio`. Package assets are read-only; user project files remain outside the install. All studio servers bind loopback by default. Master orchestrates configured adapters rather than searching sibling repositories. Keep project-specific plugins, credentials and data in the consuming project. Generic engines must reject unsupported private behavior rather than silently bypass it.


## AI authoring boundary

```text
 AI client (stdio JSON-RPC)
           |
    @synora-test/mcp
           |
   Five engine providers
           |
 scoped project assets only
           |
 manual review → Studio → runner → local evidence / reports
```

The gateway is a separate npm package with read-only discovery and validation by default and opt-in scoped writes. A separate controlled mode binds trials to a private operator policy and single-use verified PASS proof. The engine providers use their native script/suite syntax. Project roots must be explicitly selected; default and direct-authoring modes do not launch browsers/devices, execute SQL, submit HTTP requests or trigger Master workflows. Controlled mode delegates only narrow, bounded approved trial actions to engine-specific adapters. The Mobile device Recorder has a separate explicit live MCP entrypoint. Review generated tests before running them.

## Private-project migration

Install the reviewed local tarballs in a clean copy of your project first. Configure each runner's explicit project directory; keep existing business flows, SQL, collections, locator catalogs, credentials, report evidence and organization branding in the consuming project. Do not add these files to this workspace or its release tarballs.

- Web/API: configure project roots and runtime-specific environment data.
- DB: declare named driver connections with environment references. One active DB run is the conservative default.
- Mobile: provide your own approved selector catalogs and project-local reviewed helper plugins. Private account/catalog and specialized authentication behavior require a consumer-side implementation; the generic runner fails closed rather than impersonating existing roles.
- Master: configure and start each local runner independently using its adapter endpoint. External actions require explicit configuration; raw API response extraction and arbitrary shell/webhook execution are not part of the generic orchestration default.

Validate against a copy of your real workspace using authorized test devices and environments before replacing the old internal runner. The package smoke tests use synthetic local fixtures, not enterprise acceptance.

## Programmatic provider extension

Reviewed owner-local applications can explicitly call the versioned engine provider APIs for specialized private workflows. See [project-local runtime providers](providers.md). Studio, CLI and MCP keep their existing portable interfaces; private raw context and callbacks are not remotely injectable.
