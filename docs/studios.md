# Launch Studios

From the workspace root, `npm run studio` (or `npm run studio:all`) starts all five Studios in private, persistent starter workspaces; `npm run studio:web` starts only Web. Within any package, `npm run studio` opens that engine directly, including a VS Code npm task. No tests are executed on startup. The source checkout stores generated workspaces under `.local/studio-projects/<engine>`; outside the source checkout the fallback is `~/.synora/studio-projects/<engine>`. Existing files are preserved on every restart. These are synthetic local workspaces, separate from framework source. For actual test projects, pass the explicit project path below.



| Studio | Project command | Default port |
|---|---|---:|
| API | `npm run studio:api -- --project <dir>` | 7733 |
| Web | `npm run studio:web -- --project <dir>` | 7734 |
| DB | `npm run studio:db -- --project <dir>` | 7735 |
| Master | `npm run studio:master -- --project <dir>` | 7736 |
| Mobile | `npm run studio:mobile -- --project <dir>` | 7737 |

An optional `SYNORA_STUDIO_WORKSPACE_ROOT` may point to an existing, private directory for starter workspaces; each engine receives its own subdirectory. Explicit `--project` always wins; no implicit production/consumer configuration is loaded. For the Master starter, review tool endpoint configuration before running cross-tool tests, especially if custom ports are used.

Use `npm run studio:all -- --demo` to preview all five together in temporary synthetic project directories. It never executes test scenarios. Stop the processes with Ctrl+C. For a consumer root with separate `api/`, `web/`, `db/`, `master/` and `mobile/` project folders, run `npm run studio:all -- --project <consumer-root>`. An occupied port stops the launcher before starting any Studio; choose `--base-port` for a different contiguous port range.

The `studio/` entrypoint is consistent across packages; underlying server/engine source remains in its own package. Shared UI and assets live in `@synora-test/studio`. Existing data and credentials are not copied into this repository.
