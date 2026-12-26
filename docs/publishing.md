# Publishing and release checklist

This checklist covers release 1.0.2. Publishing requires maintainer credentials for npm and the VS Code Marketplace; nothing is published without those secrets.

## 1. Pre-flight

```bash
bun install --frozen-lockfile
bun check
bun test
bun run scripts/build.ts --check
bun run test:grammar
bun run smoke
# Optional, needs a display or xvfb-run:
# bun run test:e2e
```

All package manifests must share the same version. `bun run pack` checks this and fails if versions diverge.

## 2. Build and package locally

```bash
bun run pack
```

The command builds every package and writes:

```text
release/rulmarkup-core-1.0.2.tgz
release/rulmarkup-cli-1.0.2.tgz
release/rulmarkup-lsp-1.0.2.tgz
release/rulmarkup-vscode-1.0.2.vsix
```

Inspect an npm tarball before publishing:

```bash
tar -tzf release/rulmarkup-core-1.0.2.tgz
tar -tzf release/rulmarkup-cli-1.0.2.tgz    # must contain dist/index.js with shebang
tar -tzf release/rulmarkup-lsp-1.0.2.tgz
```

The VS Code package includes `dist/extension.js`, `dist/server.js`, `dist/typescript/`, `README.md`, `CHANGELOG.md`, `LICENSE.txt`, syntaxes, snippets, language config and images.

## 3. Publish npm packages

The workflow uses **npm trusted publishing (OIDC)** instead of a long-lived `NPM_TOKEN`. It requires npm CLI 11.5.1+ and Node 22.14+; the workflow runs Node 24.

### First publish (one-time bootstrap)

npm only lets you configure a trusted publisher for a package that already exists, so the initial `1.0.0` publish for each package was done manually while logged in:

```bash
npm login --registry=https://registry.npmjs.org
npm whoami --registry=https://registry.npmjs.org
npm publish ./release/rulmarkup-core-1.0.0.tgz --access public
npm publish ./release/rulmarkup-cli-1.0.0.tgz --access public
npm publish ./release/rulmarkup-lsp-1.0.0.tgz --access public
```

The packages already declare `repository.url` as `https://github.com/Rul991/rmu.git`, which matches the GitHub repository required by npm OIDC publishing.

The tag workflow skips any `@rulmarkup/*` version that already exists in the registry, so pushing `v1.0.0` after this bootstrap will not try to publish `1.0.0` twice. Later releases, including `1.0.2`, publish through trusted publishing on tag push.

After the first publish, open each package on npmjs.com, go to **Settings → Trusted publishing**, choose **GitHub Actions**, and enter:

- Organization or user: your GitHub username or organization;
- Repository: repository name without the owner;
- Workflow filename: `release.yml` (exact filename with extension);
- Environment name: leave empty;
- Allowed actions: enable **npm publish**. Configurations created after 3 September 2026 allow only `npm stage publish` by default, and `release.yml` runs `npm publish`.

Repeat for `@rulmarkup/core`, `@rulmarkup/cli` and `@rulmarkup/lsp`. A trusted publisher configuration must complete its first successful publish within two days.

After trust is verified on a tag build, remove `NPM_TOKEN` from GitHub secrets and, if desired, set **Publishing access** on each package to **Require two-factor authentication and disallow tokens**.

### Verify the release

```bash
mkdir /tmp/rmu-check && cd /tmp/rmu-check
npm view @rulmarkup/core version
npx @rulmarkup/cli --version
printf '<b>#{x}</b>' > t.rmu
printf '{"x":1}' > data.json
npx @rulmarkup/cli render t.rmu --data data.json
```

## 4. Publish the VS Code extension

Create a Personal Access Token for the Marketplace publisher `rul991`, then log in or pass `--pat`:

```bash
cd packages/vscode
./node_modules/.bin/vsce login rul991
./node_modules/.bin/vsce publish --packagePath ../../release/rulmarkup-vscode-1.0.2.vsix
# Or: ./node_modules/.bin/vsce publish --packagePath ../../release/rulmarkup-vscode-1.0.2.vsix --pat "$VSCE_PAT"
```

Install the resulting VSIX locally first if you want to check it:

```bash
code --install-extension release/rulmarkup-vscode-1.0.2.vsix
code --uninstall-extension rul991.rulmarkup
```

## 5. GitHub release

Create the `Rul991/rmu` repository on GitHub, then push `main` and the release tag. The `origin` remote is already set in this checkout:

```bash
git remote add origin https://github.com/Rul991/rmu.git   # once, if needed
git push -u origin main
git tag v1.0.2
git push origin v1.0.2
```

`.github/workflows/release.yml` builds, checks and packages artifacts on a `v*` tag. The npm job uses GitHub OIDC (`id-token: write`) and trusted publishing, with no `NPM_TOKEN`. The VS Code job publishes with the `VSCE_PAT` secret when it is configured. Without `VSCE_PAT` it only builds and uploads workflow artifacts, so manual `workflow_dispatch` runs are safe.

The workflow checks that `v1.0.2` matches `package.json` version `1.0.2`. Create the GitHub Release from the tag and attach the artifacts if you do not rely on the workflow upload.

## Version bump checklist

When preparing the next release (for example `1.1.0`):

1. Update `version` in the root `package.json` and all four `packages/*/package.json` files, plus the `@rulmarkup/core` dependency pins in `packages/cli` and `packages/lsp`.
2. Update `VERSION` in `packages/cli/src/index.ts`.
3. Add a section to `CHANGELOG.md` and `packages/vscode/CHANGELOG.md`.
4. Run the pre-flight above and `bun run pack`.
5. Publish and tag `v<version>`.
