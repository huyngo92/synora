# Project configuration

Every Studio accepts `studio --project <dir> --port <number>`. A consumer can optionally provide `synora.config.json`:

```json
{"branding":{"productName":"Example QA","organizationName":"Example","accent":"#0066B3","logo":"branding/logo.png","footer":"Quality Engineering"}}
```

Only declarative branding is exposed to the browser. Use approved local image assets and environment/secret-store references for credentials; never embed them in brand config. Read each package's docs for engine-specific suite, device, collection and connection setup.

Default non-overlapping ports: API 7733, Web 7734, DB 7735, Master 7736, Mobile 7737. Override per consumer via `--port`.

For screenshots, screen recordings and trace attachments, see [Allure evidence](evidence.md). Enable media only for reviewed local non-sensitive test flows.
