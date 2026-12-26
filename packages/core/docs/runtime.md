# Core runtime

Use `@synora-test/core/config` for validated project-local branding, `@synora-test/core/http` for loopback guards and path confinement, `@synora-test/core/run-store` for queue/history and `@synora-test/core/suite-meta` for owner/env metadata. `@synora-test/core/allure` writes safe result metadata and uses its pinned local Allure CLI. Never read secrets from branding or expose arbitrary project paths.
