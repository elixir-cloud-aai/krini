# Unreleased Cloud Components (temporary)

**Temporary, for the I/O Schema proposal (krini#47). Remove this directory
once the components are released.**

The tarballs here are the Cloud Components packages that Krini's proposal
needs before they are released:

| Tarball | Package | Source |
| --- | --- | --- |
| `elixir-cloud-wes-2.0.0-alpha.51-io.da6fe1b.tgz` | `@elixir-cloud/wes` | `packages/ecc-client-ga4gh-wes` |
| `elixir-cloud-design-2.0.0-alpha.51-io.da6fe1b.tgz` | `@elixir-cloud/design` | `packages/ecc-utils-design` |

Both are built from
[elixir-cloud-aai/cloud-components](https://github.com/elixir-cloud-aai/cloud-components)
at commit `da6fe1b` (head of the integration branch `feat/io-schema`,
which holds PRs #613, #614, #615, #618, #622, #624, #631, #632 and #633),
with `npm run build` and `npm pack` in each package. The version in
their `package.json` is set to `2.0.0-alpha.51-io.da6fe1b` (and the WES
package's dependency on the design package to the same), so that they
can't be mistaken for the published `2.0.0-alpha.51`. Nothing was published.

`package.json` names the WES tarball as a `file:` dependency and the
design tarball in `overrides`, so that the TES package uses the same
design package. The `Dockerfile` copies this directory before installing.

Known gap: from cloud-components#624 on, `ecc-utils-design-pagination-link`
reads `is-active`, but the released `@elixir-cloud/tes` (which gets this
design package through `overrides`) still sets `isActive` as an
attribute, so the task list doesn't highlight its current page until a
TES release that sets the property.

## Removing it

1. In `package.json`, set `@elixir-cloud/wes` to the released version and
   remove the `@elixir-cloud/design` entry of `overrides`.
2. Remove this directory and the `COPY vendor ./vendor` line (with its
   comment) in the `Dockerfile`, and the note in
   `docs/development/index.md`.
3. Run `bun i` and commit `bun.lock`.
4. If the released `RestWesProvider` types `getLog()` as returning a
   `LogText`, remove the `@ts-expect-error` on `TokenWesProvider.getLog()`
   in `src/lib/service-providers.ts` (the type check then fails until it
   is removed).
