# Synora Studio gallery

Real screenshots from the local Studio servers, using temporary synthetic projects. Nothing has been run: the screenshots show configuration and authoring before execution.

| Studio | Overview | Configuration |
| --- | --- | --- |
| API · Bruno | [Suite explorer](api-studio.png) | ![API collection configuration](api-detail.png) |
| Web · Playwright | [Suite explorer](web-studio.png) | ![Web suite configuration](web-detail.png) |
| DB · SQL | [Suite explorer](db-studio.png) | ![Database script selection](db-detail.png) |
| Mobile · Appium | [Suite explorer](mobile-studio.png) | ![Mobile test selection](mobile-detail.png) |
| Master · Orchestration | [Scenario explorer and tool connections](master-studio.png) | ![Master workflow configuration](master-detail.png) |

## Authoring and devices

| Web Recorder | Mobile Flow Studio |
| --- | --- |
| ![Playwright recorder configuration](web-recorder.png) | ![Appium YAML authoring and element inspector](mobile-flow-studio.png) |

![Mobile Device Lab with a synthetic unconnected device profile](mobile-device-lab.png)

[Master workflow preview](master-workflow.png)

## Reproduce

From the repository root, after installing dependencies and building the workspaces:

```bash
npm ci --ignore-scripts
npm run build
npx playwright install chromium
node packages/web/bin/synora-web.js install chromium
node scripts/capture-studios.cjs
```

The script uses five isolated fixture projects and the normal all-Studio launcher, selects a free local port range, captures the real UI at 1440 × 900, and shuts down the temporary servers. Chrome is a fallback if its standard installation is available. The Studio subprocesses use an isolated home directory, an empty executable search path, and no real credentials or device tools. Browser requests are restricted to read-only same-origin access. Screenshots do not imply verified device connection, DB credentials, API availability, or suite execution. Temporary time/port indicators can vary.
