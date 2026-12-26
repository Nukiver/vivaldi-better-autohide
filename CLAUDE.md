# Better Auto-Hide for Vivaldi

A JavaScript mod for Vivaldi's browser UI (`window.html`) that replaces the built-in *UI
Auto-hide*: delays and trigger zones per edge, and bars that never get stuck. It stays on 0.x
until every platform is confirmed in real life.

If `HANDOVER.md` exists, read it before changing the mod: architecture, decisions, failed
approaches, Vivaldi quirks. It is gitignored (local only), so the essentials are below. If it
disagrees with the code, trust the code and say so. User docs: `README.md`, `docs/DETAILS.md`.

## Commands

```bash
npm install --no-package-lock        # the repo has no lock file
npx playwright install chromium      # once
npm run check                        # syntax check
npm test                             # behaviour tests against a mock Vivaldi, about 5 min
bash test/installer-test.sh          # Linux/macOS installer, in a temporary folder
```

- The behaviour tests share one page and build on each other: run the whole suite, and don't
  edit `src/` or `test/` while it runs.
- **Never run `installer-test.sh` with sudo on a machine that has Vivaldi.** As root it also
  tests the package-manager hook, which replaces and then deletes a real one and patches the
  real Vivaldi. CI covers that part, and the Windows installer.

## Hard rules

- **Never touch React's nodes:** don't move or remove Vivaldi's elements or change their
  classes. Only `data-sah-*` attributes, CSS that targets them, and our own `.sah-*` elements.
- **Never rename** the storage keys (`smartAutoHide.*`), the `<!-- smart-autohide -->` marker,
  the `smart-autohide.*` file names, or the scheduled task, hook and LaunchAgent names. Users
  would lose their settings or keep a broken auto-patch.
- `window.html` only gets two marked `<script>` lines before `</body>`, each on its own line.
- `install.sh` must work with bash 3.2, `install.ps1` with PowerShell 5.1 (ASCII only).
- Keep the English and German strings in `STRINGS` in sync.
- Every new guard gets a test. Then remove the guard and confirm that the test fails.
- If code relies on Vivaldi behaviour nobody has observed, say so in a comment and to the owner.
- Run all three checks before every commit, on exactly the files being committed.

## Release routine

1. Bump the version in four places: line 2 and `const VERSION` in `src/smart-autohide.js`,
   `package.json` (valid semver, three parts), and the `r.version` check in `test/run-tests.cjs`.
2. Add a dated entry at the top of `CHANGELOG.md`.
3. Run all three checks.
4. Write a short release note in English with `### New`, `### Changed` and `### Fixed`.
5. Push only when the owner says so. Tag only after CI is green; tags have no `v` (`0.8.10`).

## Working with the owner

- Not a programmer: explain in plain terms, give click-by-click steps or exact commands, and
  say honestly what can't be done and why. Think along and question the approach.
- Reply in the language of their message (German or English). Docs and release notes are English.
- Small, separate commits. Never push, tag, release or rewrite history without their OK.
- The AI disclaimer stays at the top of `README.md`, above the table of contents. Keep the
  README short; details go to `docs/DETAILS.md`.
- Design: look like Vivaldi's own auto-hide. Options are global, with a per-edge override that
  only appears when ticked and keeps its values. Sliders plus free text ("17s").
- Safe defaults; anything intrusive is opt-in. Edge cases matter (corners, scrollbars,
  overlapping keys).
