# Unreleased Cloud Components (temporary)

**Temporary, for the I/O Schema proposal (krini#47). Remove this directory
once the components are released.**

The tarballs here are the Cloud Components packages that Krini's proposal
needs before they are released:

| Tarball | Package | Source |
| --- | --- | --- |
| `elixir-cloud-wes-2.0.0-alpha.51-io.f79aa61.tgz` | `@elixir-cloud/wes` | `packages/ecc-client-ga4gh-wes` |
| `elixir-cloud-tes-2.0.0-alpha.51-io.f79aa61.tgz` | `@elixir-cloud/tes` | `packages/ecc-client-ga4gh-tes` |
| `elixir-cloud-design-2.0.0-alpha.51-io.f79aa61.tgz` | `@elixir-cloud/design` | `packages/ecc-utils-design` |

All three are built from
[elixir-cloud-aai/cloud-components](https://github.com/elixir-cloud-aai/cloud-components)
at commit `f79aa61` (head of the integration branch `feat/io-schema`,
which holds PRs #613, #614, #615, #618, #622, #624, #631, #632, #633,
#635, #636, #637 and #639), with `npm ci` at the root, then
`npm run build` and `npm pack` in each package. The version in their `package.json` is set
to `2.0.0-alpha.51-io.f79aa61` (and the WES and TES packages'
dependency on the design package to the same), so that they can't be
mistaken for the published `2.0.0-alpha.51`. Nothing was published.

`package.json` names the WES and TES tarballs as `file:` dependencies
and the design tarball in `overrides`, so that every package uses the
same design package. The TES package is vendored only because
cloud-components#624 renamed the pagination link's attribute to
`is-active`: the TES package from `feat/io-schema` sets the property,
so the task list highlights its current page. The `Dockerfile` copies
this directory before installing.

## Removing it

1. In `package.json`, set `@elixir-cloud/wes` and `@elixir-cloud/tes`
   to released versions (with cloud-components#624) and
   remove the `@elixir-cloud/design` entry of `overrides`.
2. Remove this directory and the `COPY vendor ./vendor` line (with its
   comment) in the `Dockerfile`, and the note in
   `docs/development/index.md`.
3. Run `bun i` and commit `bun.lock`.
4. If the released `RestWesProvider` types `getLog()` as returning a
   `LogText`, remove the `@ts-expect-error` on `TokenWesProvider.getLog()`
   in `src/lib/service-providers.ts` (the type check then fails until it
   is removed).
