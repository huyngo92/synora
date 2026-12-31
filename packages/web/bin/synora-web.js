#!/usr/bin/env node
'use strict';

const HELP = `
Synora Web Studio

Usage:
  synora-web studio [--project <dir>]  Start local Web Studio
  synora-web codegen [url]             Open browser recorder, generate YAML flow
  synora-web run <file|dir>            Run a YAML flow file or all flows in a folder
  synora-web suite <suite.yaml>        Run a multi-group test suite
  synora-web install [browser...]      Download browsers for the bundled Playwright (default: chromium)
  synora-web show-trace <trace.zip>    Open a recorded trace in Playwright Trace Viewer
  synora-web --help                    Show this help

Options for codegen:
  --output <file>                    Save recorded flow to file (default: stdout)
  --domain-mapping <file>            Maestro domain mapping JSON file

Options for run:
  --local-extension <absolute.cjs>    Reviewed local Studio/suite extension
  --headed                           Run browser in headed mode (visible)
  --slow <ms>                        Slow down each step by <ms> milliseconds
  --browser <chromium|firefox|webkit> Browser to use (default: chromium)
  --timeout <ms>                     Action timeout in ms (default: 30000)
  --base-url <url>                   Override config.baseUrl in all flows
  --parallel <N> / -p <N>           Run up to N flows concurrently (default: 1)
  --allow-media-evidence              Reviewed local media opt-in (may contain sensitive data)
  --video [on|retain-on-failure|off]     Record isolated flow video (default: off)
  --trace [on|retain-on-failure|off] Record Playwright trace (default: off)
  --screenshot [on|only-on-failure|off]  Take screenshots (default: off; on with reviewed opt-in)
  --output-dir <dir>                 Directory for results (default: test-results)
  --no-report                        Skip default HTML report
  --custom-report                    Also write report.html and report.json
  --report-dir <dir>                 Default HTML report directory
  --live                             Stream live Chromium frames to a Studio

Options for suite:
  Same flags as run — they override values defined in suite.yaml config

Examples:
  synora-web codegen https://example.com
  synora-web codegen --output flows/login.yaml https://admin.synora/login
  synora-web run flows/login.yaml
  synora-web run flows/login.yaml --headed --slow 500
  synora-web run flows/ --parallel 3 --allow-media-evidence --trace retain-on-failure
  synora-web suite suites/regression.yaml
  synora-web suite suites/regression.yaml --headed --base-url https://staging.synora
`;

const args = process.argv.slice(2);
const command = args[0];

if (!command || command === '--help' || command === '-h') {
  console.log(HELP);
  process.exit(0);
}

switch (command) {
  case 'studio':
    process.argv=[process.argv[0],process.argv[1],...args.slice(1)];
    require('../src/studio/server');
    break;
  case 'codegen':
    require('../src/cli/codegen').run(args.slice(1));
    break;
  case 'run':
    require('../src/cli/run').run(args.slice(1)).catch(e=>{console.error(e.message);process.exitCode=1;});
    break;
  case 'suite':
    require('../src/cli/suite').run(args.slice(1)).catch(e=>{console.error(e.message);process.exitCode=1;});
    break;
  case 'install':
  case 'show-trace': {
    // Pass-through to the bundled Playwright CLI
    const { PLAYWRIGHT_CLI } = require('../src/playwright');
    const rest = args.slice(1);
    if (command === 'install' && !rest.length)
      rest.push('chromium');
    const { status } = require('child_process').spawnSync(
      process.execPath, [PLAYWRIGHT_CLI, command, ...rest], { stdio: 'inherit' });
    process.exit(status ?? 1);
  }
  default:
    console.error(`Unknown command: ${command}\nRun synora-web --help for usage.`);
    process.exit(1);
}
