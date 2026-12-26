# Mobile Studio

Launch: `npm run studio -- --project /path/to/consumer --port 7737`. This directory is the stable Studio entrypoint; runtime UI and engine code remain in their package. Shared layout/assets come from `@synora-test/studio`.


Running `npm run studio` without arguments opens a persistent private starter workspace outside the package source. Pass `--project <directory>` to select an existing consumer project explicitly. No tests run on startup.
