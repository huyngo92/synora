# Build and publish

Synora uses a single release version for eight scoped packages. The root workspace is private; the packages are individually publishable. No consumer test data, connection details, credentials or enterprise branding belong in this repository or the npm archives.

## Before the first GitHub push

Run locally from the Synora workspace:

```sh
npm ci --ignore-scripts
npm run build
npm test
npm run test:studios
npm run test:providers
python3 scripts/scan-source.py
npm run check:release
node scripts/verify-install.cjs artifacts/release-REPLACE_WITH_ACTUAL
# Optional reproducible offline check with populated cache: append --offline
# It installs the candidate using the reviewed workspace dependency graph,
# not a new unrestricted dependency resolution.
```

Configure a **private** denylist at `.local/release-scan.json` (git ignored) with a JSON `patterns` array of restricted names, domains, paths and identifiers. Do not paste private terms into public documentation or workflow files. Review all flagged files without exposing their contents; never distribute quarantined packages. Review screenshot pixels manually; text scanning does not OCR images. The scan does not guarantee that all secrets or proprietary material are absent.

Create an empty repository under your own GitHub account or organization, initially private if ownership review is still in progress. Review the complete staged source before committing (including third-party notices). Example commands, with the remote address replaced:

```sh
git init -b main
# Set package repository metadata to the actual GitHub URL before publishing.
npm pkg set repository.type=git repository.url=git+https://github.com/YOUR_ACCOUNT/synora.git --workspaces
npm install --package-lock-only --ignore-scripts
git add README.md package.json package-lock.json .gitignore .github packages docs scripts tests
python3 scripts/scan-source.py --staged
git diff --cached --stat
git diff --cached --name-only
git commit -m "Prepare Synora scoped testing framework"
git remote add origin https://github.com/YOUR_ACCOUNT/synora.git
git push -u origin main
```

If the folder already has Git history, skip initialization and inspect the existing remote/branch. Do not force-push or publish private history. Do not add `.local`, generated reports, evidence, traces, recordings, artifacts, or node_modules. The release scanners reject runtime media and Allure result directories. Ensure rights to publish framework-owned source and keep third-party notices. Framework-owned code is licensed under Apache-2.0; retain the original licenses and attribution of bundled third-party components in every release.

## GitHub Actions

Both hosted workflows pin Ubuntu 24.04 for compatibility with the bundled Web Playwright fork. Do not move to a newer runner until both browser revisions are supported.

- `ci.yml`: test PRs and main pushes; install dependencies, both shared and bundled Web Chromium revisions, and pinned Bruno CLI; build, run package contracts and boot all five Studios. No registry publishing, credentials or live test devices.
- `npm-release.yml`: manual dispatch from main, exact version, protected `npm-release` environment. Build/test in a job without OIDC permission, scan source and eight archives, install exact archives into a clean consumer, test the installed MCP gateway and controlled PASS-gated write, then pass the reviewed artifact to a separate protected publisher that verifies integrity and publishes dependency-first with npm OIDC.

In Settings → Environments create `npm-release`, restrict to main, and add required reviewers where available. Add the repository Actions secret `SYNORA_RELEASE_DENYLIST` with the private JSON (never in Git). The build job uses it to scan before uploading the sanitized candidate artifact; the protected publish job scans the downloaded bytes again. Only the publish job receives OIDC permission. Review every workflow change before approval. Configure trusted publishers in npm for each package using the exact GitHub owner/repository, workflow filename `npm-release.yml` and environment `npm-release`. See [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) and [GitHub publishing guide](https://docs.github.com/en/actions/tutorials/publish-packages/publish-nodejs-packages).

### First registry release
Trusted publishing usually requires an existing package. Confirm that your npm identity has publishing rights in the `synora-test` organization (`npm org ls synora-test`). Review the exact scanned tarballs. With npm CLI 11.15 or later, use staged publishing for review before release:

```sh
npm stage publish <exact-tarball> --access public --tag latest --ignore-scripts
npm stage list
```

Approve with 2FA in npm or use `npm stage approve <stage-id>`. Alternatively, publish directly with `npm publish <exact-tarball> --access public --ignore-scripts` after reviewing the files and confirming public release. Order: core → studio → api → web → db → mobile → master → mcp. Do not use a broad long-lived token. Configure OIDC for each existing package immediately after first release. If a scope/version is already taken, stop and verify ownership and the existing artifact. There is no automatic first-release bypass.

### Subsequent releases
Choose a new shared stable version greater than the current version. Prepare the manifests and runtime version markers with the release helper (dry-run by default):

```sh
npm run release:version -- 1.0.3
npm run release:version -- 1.0.3 --apply
npm install --package-lock-only --ignore-scripts --no-audit --no-fund
npm run test:release-version
```

Replace `1.0.3` with the intended version. The helper validates the root and all eight package manifests, exact internal dependency pins, and both runtime version markers before writing; it does not change the lockfile or contact npm. Regenerate the lockfile separately as shown (append `--offline` only if its required metadata is cached), then review the diff and run the complete preflight gates above. Commit the reviewed changes and push. From Actions choose **Publish Synora packages → Run workflow**, enter the new version, and approve the protected environment. The workflow fails closed on missing denylist, version mismatch, test failure, scan failures, installed package smoke failure or conflicting registry versions. It uploads exact scanned bytes, not a freshly repacked directory.

The registry is not transactional: if publication fails partway, check the published versions. A retry only skips a package with matching dist.integrity; mismatched existing versions abort before uploads. Do not overwrite or unpublish existing versions. OIDC credentials are generated for the authorized release job; no npm token is committed.

## Verify release

```sh
npm view @synora-test/web version
npm view @synora-test/mcp version
npm install -D @synora-test/web @synora-test/mcp
npx --no-install synora-web --help
npx --no-install synora-mcp --help
```

The current local release is not published. GitHub Actions syntax and local gates can be tested here; successful OIDC publication requires your real repository, authorizations, and existing package settings.
