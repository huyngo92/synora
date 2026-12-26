# Synora MCP
Local stdio MCP gateway for creating and validating test assets across all five Synora engines. Read-only by default; authoring requires explicit opt-in. Default authoring never executes tests. The opt-in controlled trial mode permits only narrowly approved read-only or isolated checks, and requires a verified one-use PASS proof before new-file creation. Strict controlled trials deny mutations, secrets and shell execution. Full Access is a separate explicitly owner-approved native test-runner mode that can modify test data.

See [MCP setup and workflow](docs/usage.md) and [controlled AI Test & Record](docs/ai-test-record.md) and [permission modes](docs/ai-modes.md).
