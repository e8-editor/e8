# Releasing

A release is a tag `vX.Y.Z` matching the workspace version ([ADR 0060](adr/0060-releases.md)). A session makes one only when asked.

## The number

Fixes and smaller features are patch versions, 0.5.1 then 0.5.2. A minor version is for a milestone worth a number of its own, and is Mark's to choose: say when a change seems to deserve one, and ask.

## The steps

1. **`main` is green**, and everything meant for the release is merged.
2. **The bump is a pull request of its own**, on a new branch from `origin/main`. It changes:
   - `version` in the workspace `Cargo.toml`;
   - each crate's version of the others, in `crates/*/Cargo.toml`;
   - `Cargo.lock`, with `cargo update -w`;
   - the version at the top of `packages/e8.d.ts`, with `make types`;
   - `etc/NEWS`, which gets the release's section at its top ([ADR 0110](adr/0110-news-in-help.md)): `* Changes in E8 X.Y.Z`, and under it a `** ` heading for each change users would notice, in their words, from the pull requests merged since the last tag (`gh pr list --state merged --search "merged:>DATE"`). It is what `C-h n` shows and what the GitHub Release's notes start with. Feature pull requests leave NEWS alone, so they do not conflict there.
3. **Check and merge it** as any change ([working.md](working.md)).
4. **The release makes itself.** `.github/workflows/release.yml` builds `e8` and `e8-mcp` for Apple silicon and Linux, and `E8.app`, after each merge to `main`; when the version has no tag yet it waits for that commit's tests, tags it and makes the GitHub Release. Pull requests are not built.
5. **Once the tag exists, run the Update workflows** of the tap and the flake, or leave them to pick the release up within a day: `gh workflow run Update -R e8-editor/homebrew-tap`, and the same for `e8-editor/nix`. Run before the tag exists, they find nothing new.

## When it does not go through

- **A job that never ran**, as when GitHub has no macOS runner to give, is rerun: `gh run rerun RUN --failed`. When the release run waited on a test run that failed that way, rerun the test run first and then the release.
- **The release run failed making the GitHub Release**, as it once did with an HTTP 500 from GitHub: `gh run rerun RUN --failed` finishes it.
- **A test failed on `main`**: the release waits. Fix `main` first; the tag is made when its tests pass.

## The website

`.github/workflows/website.yml` builds the site again after a merge to `main` that changes `website/` or `crates/e8-web/`, which every version bump does. It needs starting by hand, `gh workflow run website.yml --ref main`, after a package's new tag, as e8-themes's, since the site takes each package at its newest tag, and after a fix to the web build outside those folders, as in `e8-core`.

Before it deploys, it starts the page in a headless Chromium with `website/smoke.mjs`, which fails if the page or E8's worker logs an error, E8 does not show `welcome.org`, or `M-:` does not find Org's export, Babel and the site's ports. `make check` only compiles the web build, so a change that may break E8 in a browser is checked by running the smoke test on a build put together with `website/assemble.sh`, as its header says.

## The ports

A port's repository keeps a `NEWS` of the same form, written when it is tagged, which `C-h P` shows. Tagging a port is Mark's ([working.md](working.md), "The port repositories").
