# Local Web evidence

Screenshots, trace and video are **off by default**. HTML/JSON and sanitized Allure
execution metadata remain available without recording. A browser screen or trace
can contain credentials, personal data, cookies, request headers and responses;
automation cannot guarantee redaction from image/video/trace bytes. Review the
flow, target, data and redirects before enabling them; avoid login/MFA, production
or sensitive test data. Never upload raw evidence or commit it.

## CLI

```sh
synora-web run flows/synthetic.yml --allow-media-evidence --screenshot on --video on --trace on --custom-report
synora-web suite flows/suites/synthetic.yml --allow-media-evidence --screenshot on --video retain-on-failure --trace retain-on-failure
```

The flag is an explicit, local operator opt-in. Suite YAML can choose screenshot
`on|only-on-failure|off`, video and trace `on|retain-on-failure|off`, but cannot
grant authorization. With opt-in, screenshot defaults to `on`; video and trace
default to `off`. The same opt-in is required for local live frames and the
`assertScreenshot` command, which no longer accepts an arbitrary output path.
The runner retains a single case screenshot, not files named by YAML steps.

Each executed case may have its final viewport PNG, one WebM recording and
one ZIP Playwright trace. Playwright's own video recorder requires its browser
and bundled FFmpeg installation. Isolated flows (including a single-flow
group) can record video; shared sequential groups cannot record per-flow video
without disrupting the shared page, so video is omitted. Screenshot/trace
remain per-flow. Persistent authentication profiles (`userDataDir`) always
suppress media, including live recording. The trusted programmatic provider
and AI/MCP pathways never grant media consent.

Retained evidence is inside the run output's `evidence/` folder, generated
names only, up to 8 MB per PNG, 32 MB per video/trace, 32 files and 64 MB overall.
Playwright can temporarily produce larger recordings before retention; these
are discarded. Missing/over-limit recordings are omitted and never marked
as a successful attachment. Media is not proof of an assertion passing: the
case status is determined independently.

## Studio and Allure

Start local Studio with `SYNORA_WEB_MEDIA_EVIDENCE=1` in the process environment,
then explicitly check local evidence consent in Run configuration and select
capture modes. Consent is **not** remembered between runs. Debug and reruns
do not silently opt in. On completion, local HTML shows the screenshot and
download links, and Allure 3 attaches the reviewed retained evidence for each
executed case. Without authorization Allure contains sanitized structured logs.
Studio binds to loopback; the evidence route checks its run and generated
filename and sends video/trace as downloads. Keep all report directories local.
