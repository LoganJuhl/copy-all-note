# Releasing

A version tag builds a **draft** GitHub release. The workflow does not publish it.

## Version

Use the same `x.y.z` version, without a leading `v`, in:

- `package.json`
- `package-lock.json` at the top level and in `packages[""]`
- `manifest.json`
- `versions.json`, mapped to the minimum Obsidian version actually tested
- `CHANGELOG.md`
- `.github/release-notes/<version>.md`

Keep old `versions.json` entries. Don't move a tag or replace files from a release already distributed.

## Check

```bash
npm ci
npm audit
npm audit --omit=dev
npm run release:prepare
```

`release:prepare` lints, typechecks, tests, builds, checks metadata and runtime imports, then writes:

```text
dist/
├── SHA256SUMS.txt
└── copy-all-note/
    ├── main.js
    ├── manifest.json
    └── styles.css
```

Report development-tool advisories separately from shipped runtime exposure. The bundle imports only Obsidian at runtime.

Install `dist/copy-all-note/` in a throwaway vault. For behavior changes, run the relevant matrix in [CONTRIBUTING.md](../CONTRIBUTING.md). If `main.js` and `styles.css` match a release already tested, record that comparison and its limitations, then smoke-test loading, header copy, command copy, and the exact clipboard text.

Don't commit dependencies, generated files, vaults, local settings, logs, source maps, archives, or credentials.

## Review and tag

Review the diff, open a pull request against current `main`, and wait for CI and review. After merge, fetch `main` and confirm the commit SHA, version fields, compatibility mapping, and changelog.

Create an annotated tag matching that version and push it. The release workflow in `.github/workflows/release.yml` runs these steps.

1. Check that the tag matches `manifest.json`.
2. Install dependencies from the committed lockfile and run `release:prepare`.
3. Check the packaged files against `dist/SHA256SUMS.txt` and attest the three runtime files.
4. Open a draft release using `.github/release-notes/<version>.md` and attach only `main.js`, `manifest.json`, and `styles.css`.

## Publish

Require a successful release workflow. Check the draft's tag, notes, assets, attestations, and that it is not marked prerelease.

Rebuild the exact tag with `npm ci` and `npm run release:prepare`. Download the three draft assets into a separate `copy-all-note/` folder. From its parent directory, run `shasum -a 256 -c /path/to/repo/dist/SHA256SUMS.txt` using the checksum file from the clean build. Compare the downloads byte-for-byte with the build and confirm the vault smoke test covered those runtime files. Resolve unexpected differences before publishing.

Publish the draft after that review. Download the public assets without authentication and compare their hashes with the verified draft.

## Community directory

Copy All Note is [listed in Community](https://community.obsidian.md/plugins/copy-all-note). The directory reads `manifest.json` on the default branch; its version needs a matching public GitHub release. Users can download updates in Obsidian after publication. A new release does not need a new directory submission.

For a new plugin, use the current [submission instructions](https://docs.obsidian.md/plugins/releasing/submit-plugin). If a review fix changes the runtime files or manifest, ship a new version rather than replacing published assets.

After publication, verify the version, installation, enabling, and copying through **Settings → Community plugins** in a clean vault.
