# Core runtime

Use `@synora/core/config` for validated project-local branding, `@synora/core/http` for loopback guards and path confinement, `@synora/core/run-store` for queue/history and `@synora/core/suite-meta` for owner/env metadata. `@synora/core/allure` writes safe result metadata and uses its pinned local Allure CLI. Never read secrets from branding or expose arbitrary project paths.
