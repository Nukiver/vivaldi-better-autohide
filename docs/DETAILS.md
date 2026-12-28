# Better Auto-Hide – details

Everything that didn't fit on the [main page](../README.md): all installer options, recommended values, FAQ, how the mod works, troubleshooting and the full list of known limitations.

## All installer options

| Windows (`install.cmd …`) | Linux / macOS (`install.sh …`) | |
|---|---|---|
| `-NoSettingsPage` | `--no-settings-page` | no section in Vivaldi's settings page (open the settings by right-clicking any screen edge) |
| `-VivaldiPath <dir>` | `--path <dir>` | unusual install location |
| `-RegisterAutoPatch` | `--register-autopatch` | re-apply automatically after Vivaldi updates |
| `-UnregisterAutoPatch` | `--unregister-autopatch` | only remove that again; the mod itself stays installed |
| `-Uninstall` (`uninstall.cmd`) | `--uninstall` | remove the mod, and the automatic re-applying with it |

Your settings live in your Vivaldi profile and survive updates and reinstalls.

Uninstalling with `-VivaldiPath` / `--path` only touches that Vivaldi. If the automatic re-applying was set up for another one, it is kept.

### Platform notes

- **Windows:** if Vivaldi is installed for all users (`C:\Program Files`), run the installer as administrator. `-RegisterAutoPatch` re-applies the mod at logon and every 2 hours (no admin needed).
- **Linux:** `--register-autopatch` adds a package-manager hook: **apt** (`/etc/apt/apt.conf.d/99vivaldi-smart-autohide`), **pacman** (`/etc/pacman.d/hooks/vivaldi-smart-autohide.hook`) or **dnf** (needs the `post-transaction-actions` plugin; without it, run the installer again after updates). Flatpak and Snap installs are read-only and can't be patched.
- **macOS:** modifying the app bundle breaks Apple's code seal. Vivaldi still starts normally, but if its built-in updater complains, run `bash install/install.sh --uninstall`, update Vivaldi, then install again (uninstalling also removes the LaunchAgent, so add `--register-autopatch` if you use it). For the LaunchAgent (`--register-autopatch`) you may also have to allow `/bin/bash` under *App Management*.

## Recommended values

The defaults are tuned for a **maximized window with neighbouring monitors**:

| Edge | Show after | Hide after | Trigger zone | Why |
|---|---|---|---|---|
| Top | 150 ms | 350 ms | 3 px | The top edge is a "wall" (the mouse stops there), so a short delay is enough |
| Left / Right | 400–450 ms | 350–400 ms | 6 px | Borders other monitors: the mouse doesn't stop here, so the zone must be wide enough to hit. Crossing over takes < 50 ms, so it never triggers |
| Bottom | 200 ms | 300 ms | 3 px | Only active if a toolbar sits there |

Too sluggish? Try 250 ms on the sides. Still opening by accident? Use 600 ms+.
Hard to hit? Widen the trigger zone. It covers that many pixels of the page,
e.g. part of a scrollbar at the right edge. If that gets in your way, tick
**Click-through** for that edge (see FAQ).

## FAQ

**Two edges fight over the corner / a button at the end of an open toolbar opens another edge.**
While a toolbar is open, the other edges' trigger zones are shortened so they
don't cover it. Where two closed edges' zones overlap, only one reacts: by default
the edge with the shorter "Show after", or your own order under *Behaviour →
Overlapping trigger zones*. The *Hand-over delay* (default 300 ms) keeps the next
edge from opening instantly when you leave a toolbar at a corner.

**I want to click something behind a trigger zone (e.g. the page's scrollbar).**
There are two ways; try which suits you better:

- **Click-through** (per edge): resting still opens the toolbar. The first click
  or wheel step in the zone moves it out of the way for 4 seconds.
- **Ignore key** (*Behaviour*, or per edge): while you hold it, the trigger zones
  step out of the way. Clicks, dragging and scrolling reach what's behind them, and
  nothing opens. If you're still dragging (e.g. the scrollbar) when you let go of
  the key, the zones wait until you release the mouse button. When they come back,
  a resting mouse opens nothing; move it to use the edge again. Optional: *Keep
  ignoring after release* keeps them away a little longer (not after a quick
  shortcut with the same key). Only Ctrl, Alt, Shift or Cmd work.

In debug mode, a zone that lets the mouse through is shown in blue.

When keys overlap, ignoring always wins: same key as the instant-open key (the
settings warn, more strongly if toolbars open *only* with that key), both keys held,
or the instant key during the release delay. On Windows and Linux, Alt pressed on
its own can also open Vivaldi's menu; Ctrl or Shift avoid that.

**What happens when I download something?**
The mod shows the edge where Vivaldi shows downloads: the panel edge, or the
toolbar where you put a Downloads button. Whether the Downloads panel or popup
itself opens is Vivaldi's choice (*Settings → Downloads → Display Downloads
Automatically*). In *Downloads* (mod settings):

- *Show it when a download starts* (on)
- *Keep it shown while downloading* (on, at most 30 minutes)
- *Hide after the download finished* (3 s; the bar's own close delay follows)
- *Show it briefly when a download finished* (on): if you dismissed it meanwhile.

Moving the mouse onto that edge and away, or clicking into the page, ends this
early; the bar then behaves normally. The Downloads panel (docked or floating) and the
popup of Vivaldi's Downloads button belong to their bar: with the mouse on them the bar
stays open, and when the bar hides, they hide too. The section only shows up if Vivaldi gives
the mod its downloads interface.

**Two Vivaldi windows side by side: a bar stays open when I move to the other window.**
Fixed in 0.8.11. The window the mouse moves into now tells the other one, which
closes its bar right away. On macOS, moving from a bar into the page or another
window also no longer counts as "still on the bar".

**A popup (e.g. Ctrl+Shift+A / the Tab Button) is covered by an open bar.**
Popups at the window edge move next to the floating bar while it is open, and back
when it closes (not while the mouse is on them). If one doesn't: run `BetterAutoHide.snapshot(5)` in the UI
console, open the popup within 5 seconds, then `copy(window.__betterAutoHideSnapshot)`
and attach the result to an issue.

**Do my settings sync between computers?**
With *Sync these settings between devices with Vivaldi Sync* on (default), they
ride along with Vivaldi Sync as extension data. The newest change wins. The sync
switch and debug mode stay per device. A freshly installed device waits for the
synced copy instead of pushing its defaults. If it doesn't arrive, check that
extensions are among your synced data and look at `vivaldi://sync-internals`
("Extension settings"). The fallback is *Export to file… / Import from file…*.

**What does "Clicking the edge shows the toolbar immediately" do?**
When the mouse is in a trigger zone, a left click opens the toolbar without
waiting for the "Show after" delay. It's handy if you set long delays. Turn it
off if you often click page elements right at the screen edge, or use
Click-through for that edge (next question).

**The right trigger zone sits on the page's scrollbar. Do I have to choose between a tiny zone and no scrollbar?**
No: open the edge's card (e.g. *Right*) and tick **Click-through
(scrollbar-friendly)**. Resting the mouse there still shows the toolbar. A click,
drag, right-click or wheel step in the zone never opens it. Instead the zone
steps aside for 4 seconds, so the scrollbar underneath gets the following clicks
and scrolling. The zone comes back right away once the mouse moves elsewhere.
The honest limit: the **very first** click or wheel step is used up to unlock it.
A web page element can't let clicks through while still noticing the mouse resting
on it, and the mod can't pass a click on to the page, because the page runs in a
separate process. For that edge, this option overrides "Clicking the edge shows the
toolbar immediately". The settings say so too.

**Does the blur cost performance?**
A little. The GPU blurs the page area behind a toolbar, but only while that
toolbar is visible and translucent. Hidden toolbars cost nothing, and at 100 %
opacity or blur 0 the effect is switched off completely. On weak integrated
graphics with a video playing behind an open toolbar you might notice it. Then
use a smaller blur or 100 % opacity.

## Other mods and patch scripts

The installer works the way Vivaldi's
[Modding Vivaldi](https://forum.vivaldi.net/topic/10549/modding-vivaldi) guide
describes JS mods. It changes only `window.html` (after a one-time backup,
`window.html.sah-backup`) and adds two `<script>` lines inside `<body>`, each on a
line of its own and marked `<!-- smart-autohide -->`. The script loads its
stylesheet itself, so nothing goes into `<head>`. Uninstalling removes exactly these
lines and leaves other mods alone.

- **Other JS mods** (e.g. a `custom.js`) keep working side by side.
- **Patch scripts from the forum**
  ([Patching Vivaldi with batch scripts](https://forum.vivaldi.net/topic/10592/patching-vivaldi-with-batch-scripts))
  that rebuild `window.html` from their own backup also remove our lines. Run the
  installer again afterwards; with `-RegisterAutoPatch` / `--register-autopatch`
  it does that by itself.
- **CSS mods** via *Custom UI Modifications* are unaffected.
- **Reporting bugs to Vivaldi:** uninstall the mod first and check whether the
  problem is still there. Vivaldi asks this for every mod, because they can't
  reproduce issues caused by modified files.

## How it works

Vivaldi's UI is a web page (`window.html`) rendered with React, and mods can add
a script to it. Better Auto-Hide:

1. **Finds the toolbars and the edge they sit on**, using their position rather
   than class names, so any layout works.
2. **Turns them into overlays:** each bar is pinned (`position: fixed`) exactly
   where Vivaldi put it and slid off-screen. The page gets the freed space and
   doesn't jump when a bar appears.
3. **Adds invisible trigger strips** at the window edges. Web pages run in a
   separate process and send no mouse events to the UI, so the edges need their
   own hover zones.
4. **Runs a small state machine per edge:** `idle → armed (open delay) → open →
   closing (close delay) → idle`, with guards and a watchdog.

It never changes Vivaldi's own class names or moves its elements. It only adds
`data-sah-*` attributes and its own elements, which keeps it compatible with
Vivaldi's React UI.

```
src/smart-autohide.js    the mod (well commented, start reading at the top)
src/smart-autohide.css   static styles; per-bar geometry is generated at runtime
install/                 installer / updater scripts
test/                    mock Vivaldi page + Playwright behaviour tests
tools/diagnose.js        diagnostics snippet for bug reports
```

## Troubleshooting

- **Nothing happens:** did you restart Vivaldi completely? Is Vivaldi's own UI
  Auto-hide off? (The mod pauses and shows a warning while it is on.)
- **Settings section missing:** right-click any screen edge to open the settings
  window. If your Vivaldi UI language isn't English or German, please open an
  issue with the heading of the *UI Auto-hide* section.
- **Debug mode** (in the settings) colours the trigger zones and logs every
  decision to the UI console: `vivaldi://inspect/#apps` → *inspect* below
  `window.html`.
- **A toolbar is missing at its edge:** click **Re-detect toolbars** in the
  settings. `BetterAutoHide.status().candidates` shows what the mod saw.
- **A bar got stuck:** right afterwards, run `copy(BetterAutoHide.report())` in
  the UI console. It copies the last ~200 decisions (and why a bar stayed open)
  to the clipboard. Please attach it to an issue.
- **Console API:** `BetterAutoHide.status()`, `.report()`, `.set({...})`,
  `.openSettings()`, `.rescan()`, `.reset()`.
- **Layout questions:** run [`tools/diagnose.js`](../tools/diagnose.js) in the UI
  console and attach the output.

## Known limitations

- This is an **unofficial mod**. Vivaldi doesn't support JS mods, and a future
  Vivaldi version can break it. The installer keeps a backup
  (`window.html.sah-backup`), and uninstalling removes the mod's lines again.
- On auto-hidden edges the page is stretched to the window edge, removing the few
  pixels Vivaldi normally leaves next to the panel strip.
- Panels with their own solid background (e.g. Downloads) can't be made
  translucent. While such a panel is open, its edge is shown solid in exactly
  the panel's colour.
- If a toolbar colour doesn't match your theme, please attach
  `copy(BetterAutoHide.report())` to an issue. Its `colors` section shows where
  each colour came from.
- Hiding the macOS window buttons uses an undocumented Vivaldi function
  (`vivaldi.windowPrivate.setControlButtonsPosition`). If a Vivaldi update
  changes it, the buttons simply stay visible. Vivaldi only offers a few fixed
  positions for them; if they don't line up with the floating top bar, pick another
  one under *Window buttons position* (each change previews the top bar).
- The trigger strip covers the outermost few px of the page (e.g. the outer
  edge of a scrollbar at the right screen edge). With **Click-through** on for
  that edge, the first click or wheel step there unlocks it and everything after
  reaches the page.
- A mod can't see the mouse *inside* the operating system's resize border of a
  normal window (Vivaldi's built-in auto-hide can, it runs in native code). The
  mod compensates: reaching into the border from inside, or entering the window
  next to an edge, counts as touching that edge. Only a mouse that stays
  entirely inside the border goes unnoticed.
- Resizing the panel or tab bar width can behave oddly while the bar is an
  overlay. If so, turn that edge off briefly while resizing.
- Native menus are invisible to the mod. After you open one from a bar, the bar
  stays open for up to 6 s.
- The anti-stuck timeout can't tell a "frozen" mouse from one that is just
  resting on a bar. If you keep the mouse perfectly still on an open bar longer
  than the timeout, the bar hides. Increase the timeout or set it to 0.

## Development

```bash
npm install
npx playwright install chromium     # or: set CHROME_PATH to an installed Chrome
npm test                            # mod behaviour, ~130 tests in headless Chromium
bash test/installer-test.sh         # Linux/macOS installer
powershell -File test\installer-test.ps1   # Windows installer
```

GitHub Actions runs all of them on Linux, macOS and Windows for every push.
The mod tests run against `test/mock-vivaldi.html`, a simplified copy of
Vivaldi's DOM. They check the logic but don't replace testing in real Vivaldi.
Pull requests are welcome. Please describe your Vivaldi version, OS and toolbar
layout.
