# AI-assisted API authoring with MCP

The API MCP adapter exposes local collection metadata and a structured Bruno HTTP request authoring workflow. It never reads environment values, credentials, raw request source or raw execution logs. The default authoring mode does not execute scripts, call a target service, or start a suite. The separately enabled Test & Record mode below can issue one operator-approved status-only HTTP trial; Full Access can run existing collections with the normal Studio runner in a pinned test environment.

## Connect

Install the Synora MCP package according to the [monorepo setup](../../../README.md) and point the gateway at the **API test project directory**, not the framework source directory.

```sh
synora-mcp --project /path/to/api-project --tool api
```

Read-only is the default. To allow a connected AI to create collections or write requests:

```sh
synora-mcp --project /path/to/api-project --tool api --allow-write
```

Example stdio MCP client configuration (use the absolute local CLI path if needed):

```json
{
  "mcpServers": {
    "synora-api": {
      "command": "synora-mcp",
      "args": ["--project", "/path/to/api-project", "--tool", "api"]
    }
  }
}
```

Add `--allow-write` only when you intend the AI to write project files. A request that replaces an existing .bru file also requires the explicit tool argument `overwrite: true`.

## Available tools

| Tool | Inputs | Purpose |
| --- | --- | --- |
| `api_list_collections` | None | List collection IDs, names, relative paths and environment names/counts. |
| `api_describe_collection` | `collectionId` | List request relative filenames, folder names and count of local data files. |
| `api_create_collection` | `directory`, `name` | Create a new empty collection within `automation/` or `collections/`. Requires write permission. |
| `api_validate_request` | Structured request object (below) | Render a Bruno draft and list variables without any filesystem writes. |
| `api_write_request` | `collectionId`, `requestPath`, `request`, optional `overwrite` | Write the validated draft into an existing active collection. Requires write permission. |

## Authoring example

Ask the AI to list and select a collection. Validate this request specification first:

```json
{
  "name": "Get test item",
  "method": "GET",
  "urlPath": "/api/v1/items/{{itemId}}?scope={{scope}}",
  "baseUrlVariable": "baseUrl",
  "sequence": 1,
  "expectedStatus": 200,
  "bearerVariable": "accessToken"
}
```

The tool returns a generated Bruno DSL draft with the expected status assertion and only the **names** of referenced variables: `baseUrl`, `itemId`, `scope` and `accessToken`. Review it, then call `api_write_request` with the selected collection ID, a relative path such as `requests/get-item.bru`, and the same request object.

For POST, PUT, PATCH or DELETE, add an optional `jsonBody` object:

```json
{"label":"{{testLabel}}","enabled":true,"quantity":2}
```

To keep credentials and raw data out of AI prompts, all JSON string and query values must be variable references. Sensitive fields must be variables, not numbers, booleans or literal strings. The URL host is always a variable. All environment values remain in your own local Bruno environment files; do not paste tokens/passwords into an AI tool call.

## Supported scope and limitations

- Generates Bruno HTTP GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS with none/bearer auth and one exact HTTP status assertion.
- Supports static relative path segments and variable references, optional JSON object and query variable references.
- Validates the declarative specification, then renders the DSL. This is not a full arbitrary Bruno parser or semantic verification; custom pre/post scripts, SOAP, GraphQL, schema assertions, raw bodies and custom authentication should be authored and reviewed in Bruno or your trusted editor.
- Will not write environment, collection-default or folder-default files. Attempts to traverse outside collection, replace symlinks/hard links or use reserved file names are refused.
- Default authoring does not validate live APIs or modify data. Use the separate guarded trial mode below for a limited status assertion, then run reviewed requests through API Studio using the correct approved test environment.

The package development test executes generated Bruno DSL against a synthetic loopback server only, including bearer placeholder resolution, query variables, JSON body and exact HTTP status assertion.

## AI Test & Record (opt-in)

This is a separate mode of the shared MCP gateway. It is intentionally much narrower than normal API Studio execution. The operator creates the private policy locally, never through the AI:

```sh
synora-mcp --project /path/to/api-project --tool api --test-record --policy /absolute/synora.ai.local.json
```

Follow the gateway's shared policy-file instructions. Set its `engines.api` entry to the following object, replacing the example loopback port and paths with exact endpoints approved for read-only trials:

```json
{
  "enabled": true,
  "origin": "http://127.0.0.1:8080",
  "paths": ["/health", "/catalog"],
  "timeoutMs": 5000
}
```

- `enabled` must be true. An absent/disabled or malformed policy blocks execution.
- `origin` must be an exact canonical HTTPS origin or literal HTTP loopback origin (`127.0.0.1` or `[::1]`), without credentials, path, query, fragment, trailing slash or redundant default port.
- `paths` is an explicit list of 1–100 static absolute paths, without traversal, wildcards, query, fragment or encoded segments. There is no prefix matching. Each exact path must be safe for unauthenticated GET/HEAD.
- `timeoutMs` is an optional integer from 1000 to 10000, default 5000.
- The AI cannot set or override the policy, origin, credentials, headers, timeout or approval list. TLS certificate verification remains enabled, redirects are not followed, and no retry is performed.

After listing existing collections, ask the AI to validate a new request draft, then call `api_trial_draft` with the exact same shape as formerly used for `api_write_request`:

```json
{
  "draft": {
    "collectionId": "REPLACE_WITH_DISCOVERED_ID",
    "requestPath": "requests/health.bru",
    "request": {
      "name": "Health check",
      "method": "GET",
      "urlPath": "/health",
      "expectedStatus": 200
    }
  }
}
```

Only new filenames inside an existing active collection are eligible. The adapter validates the proposed Bruno DSL and destination without creating directories or files. It accepts only GET/HEAD, the standard `baseUrl` variable resolved against the operator's approved origin, and the exact approved static path; no bearer auth, query parameters, body, scripts, custom headers, credentials or additional variable references. POST/PUT/PATCH/DELETE/OPTIONS, auth and unapproved paths are blocked before connecting.

The adapter issues one actual status-only HTTP request. It discards response bodies and headers; only bounded status, timing, request-attempt count and reason-code metadata enter the MCP result. A failed expectation, timeout, connection failure or redirect yields FAIL with no authoring proof; a prohibited request yields BLOCKED without connecting. The shared gateway returns a `trialId` only on verified PASS, then `api_commit_trial` can save the exact approved draft using that proof. Direct unverified writes are not exposed in this mode. Changes to the draft require a fresh trial.

**Important:** HTTP GET/HEAD does not mathematically guarantee absence of server-side effects. The operator must confirm each allowlisted endpoint is safe, and should prefer an isolated local fixture or a dedicated non-production read-only environment. Never allow an endpoint that triggers state changes, side effects, charges or notifications. This trial validates the status assertion against the exact approved target; it does not execute Bruno hooks, authentication, collection/suite scripts or arbitrary business workflows, and cannot prove safety or correctness on another environment. Review the saved request and its actual runtime environment before running from Studio. API environment and credentials remain local and are never read by this adapter.

## Full Access (explicit operator approval)

Full Access is separate from the strict Test & Record workflow above. It delegates to an already-running, operator-approved local API Studio, including native Bruno GET/POST/PUT/PATCH/DELETE and the collection's own scripts. **This can write, delete or otherwise change test data.** The operator must explicitly confirm the project, test environment and all configured targets before enabling it. A pinned environment is not proof that a request or script cannot target another host; inspect all collection requests, inherited configuration, authentication and pre/post hooks first. Never approve a production or mixed-target collection. Cancelling a run does not undo changes that already occurred.

Start the Studio yourself in the exact API project:

```sh
SYNORA_AI_FULL_POLICY=/absolute/synora.ai.local.json synora-api studio --project /path/to/api-project --port 7733
synora-mcp --project /path/to/api-project --tool api --mode full-access --policy /absolute/synora.ai.local.json
```

Follow the gateway's Full Access policy instructions, including its explicit test-environment and full-access acknowledgements. Set `engines.api` in that private policy file:

```json
{
  "enabled": true,
  "studioOrigin": "http://127.0.0.1:7733",
  "environment": "uat",
  "maxIterations": 100,
  "aiToken": "REPLACE_WITH_LOCAL_64_HEX_TOKEN"
}
```

- The private policy must be file mode 0600 and include a random 32-byte token (64 hex characters) for this Studio. Generate the token locally and never give the value to AI or put it in source control. Start the Studio with the same policy file path; the gateway sends the token only over the verified loopback bridge. Missing/wrong token or mismatched operator policy blocks all Full endpoints. The identity probe alone returns the project fingerprint without the token.
- The gateway verifies the approved literal local Studio origin and API project fingerprint. Only the operator's exact `environment` is sent; the AI cannot override the environment, TLS trust, credentials, origin or environment variables.
- Set a nonempty environment name that exists in the collection. For an intentionally standalone synthetic collection with no environment file, both `"environment": ""` and `"allowNoEnvironment": true` must be explicitly configured and permitted by the gateway.
- `maxIterations` is an optional cap from 1–10000 (default 100). Dataset runs require an explicit iteration count within the cap; they never silently consume the entire dataset.

| Tool | Inputs | Purpose |
| --- | --- | --- |
| `api_full_run` | `collectionId`, optional `taskFilter`, `dataFilePath`, `iterationCount`, `parallel` | Submit a native Studio test. Omit `taskFilter` to select the entire collection; choose a specific request or folder for narrower scope. Returns an owned run ID and normalized status. |
| `api_full_status` | `runId` | Inspect bounded counts and queue/run status only. |
| `api_full_cancel` | `runId` | Request cancellation of a run started by this Full Access session. |

The bridge uses dedicated authenticated API Full routes, checks exact collection and dataset scope in the local project, enforces iteration limits and environment against the server-side operator policy, requires TLS verification, and refuses raw environment values and arbitrary HTTP routes. It returns no raw logs, report content, request or response bodies, credentials, or environment values. Status and cancellation are limited to run IDs started by the same MCP session. Run ownership is not restored after restarting the MCP gateway or the Studio; use the regular local Studio for those historical runs. This bridge does not automatically retry uncertain submissions; inspect the Studio before trying again. Normal API Studio usage is unchanged.
