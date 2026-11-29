# Smart Auto-Hide for Vivaldi

**Auto-hide for Vivaldi's toolbars that doesn't get in your way:** per-edge open
and close delays, adjustable trigger zones, and bars that don't get stuck or
pop open when you move the mouse to another monitor.

> **A note on how this was made, in full honesty:** I did not write a single
> line of this code. The whole project (the mod, the installers, the tests and
> this README) was written by Claude, Anthropic's AI, in one long conversation
> with me. I'm just a guy who was annoyed by Vivaldi's built-in auto-hide. My
> part was describing what I wanted, testing every version in my own browser
> and reporting the bugs I found. Keep that in mind, and feel free to read the
> code before you trust it with your browser: everything the mod does is in two
> files under [`src/`](src/).

> 🇩🇪 Deutsche Kurzanleitung [weiter unten](#deutsch--kurzanleitung).

<!-- TODO: add a screenshot / GIF of the settings and the bars sliding in -->

---

## Why?

Vivaldi 7.9+ has a built-in **UI Auto-hide**. It's a great idea, but on many setups:

- **Monitor switching:** when you move the mouse to a neighbouring screen and
  brush the window edge on the way, panels or the tab bar pop open.
- **No delay:** bars open after 0 ms, even when you only wanted to click
  something near the edge of the page.
- **Stuck bars:** the top bar sometimes stays open long after the mouse is
  back on the page.

Smart Auto-Hide replaces the built-in behaviour with a small, configurable state
machine.

## Features

- **Per edge** (top / left / right / bottom), whatever your layout: tabs on the
  side, address bar at the bottom, panels left or right. Bars are detected
  automatically.
  - on / off
  - **Show after** (open delay): just passing by never opens anything
  - **Hide after** (close delay): `0` hides instantly
  - **Trigger zone** width in px
  - **Click-through (scrollbar-friendly):** clicks, drags and the mouse wheel in
    the trigger zone go to the page underneath (e.g. its scrollbar), resting
    still opens the toolbar
- **Sliders plus free number fields:** the slider covers the useful range, and
  the field accepts anything (`17s`, `1.5 s`, `2min`).
- **Anti-stuck:**
  - hides immediately when the mouse leaves the window (maximized or not) or the window loses focus
  - hides when you click into the web page (but **not** when you click a tab)
  - a watchdog closes bars whose "mouse left" event got lost
  - **anti-stuck timeout:** if the browser still reports the mouse on a bar
    after it hasn't moved for a while (default 6 s), the bar is hidden anyway
  - `Esc` hides everything
- **Typing guard:** a bar stays open while you are *typing* in the address bar or
  a search field. Merely having focus there doesn't count, which is one of the
  causes of stuck bars.
- **Keyboard friendly:** `Ctrl+L` / `F6` etc. reveal the bar; typing into a
  hidden but focused field brings it back.
- **Menus and drag & drop:** bars stay open while a bookmark folder or context
  menu is open, or while you drag a tab.
- Optional **instant-open key** (Ctrl / Alt / Shift): hold it while touching an
  edge to skip the delay. Or **click the edge** to open instantly.
- **Floating tiles with a frosted-glass look**, like Vivaldi's own auto-hide.
  Address bar and bookmarks bar form one seamless tile, in the same colour
  Vivaldi's own auto-hide uses (read from Vivaldi's styles).
  Opacity, blur, distance from the edge, corner radius and animation speed are
  global by default, or can be set **per edge**.
- **One toolbar at a time** (like Vivaldi): side bars use the full window height,
  and opening another edge closes the current one.
- **Overlapping trigger zones handled:** an open toolbar is never covered by
  another edge's trigger zone, so buttons at its ends work. In a corner where two
  zones overlap, the edge with the shorter "Show after" wins, or set your own
  order (e.g. top → right → left → bottom).
- **macOS:** the window buttons (close, minimize, full screen) hide together with
  the top toolbar.
- **Sync & backup:** settings travel between your devices with Vivaldi Sync, and
  can be exported to / imported from a JSON file.
- **Window-frame aware:** operating systems count the outermost pixels of a
  window as frame or resize border. Pushing the mouse against the top of the
  screen keeps the bar open, and so does reaching into the resize border of a
  normal window or the macOS menu bar. Leaving towards a neighbouring monitor
  still closes it immediately.
- **Strict mode** (requested in the forum): toolbars open *only* while the
  instant-open key is held, so they never open by accident.
- **Global settings:** a change applies live in every Vivaldi window. Vivaldi's
  separate settings window is left alone.
- **Settings live inside Vivaldi:** *Settings → Appearance*, right below
  *UI Auto-hide*, or right-click any screen edge. Changes apply instantly and are
  synced across windows.
- English and German UI.

## Requirements

- Vivaldi **7.9 or newer** (developed against **8.3**)
- **Windows** 10/11, **Linux** (deb/rpm/AUR packages in `/opt/vivaldi`) or **macOS**
- Not supported: Flatpak and Snap installs (read-only)

> Status: developed and tested on Windows 11. The Linux and macOS installers and
> the platform-specific edge handling are tested automatically on GitHub
> Actions; feedback from real Linux/macOS setups is very welcome.

## Installation

Download this repository (**Code → Download ZIP**, or a file from
**Releases**) and unpack it somewhere **permanent**. The auto-update hooks below
run the installer from that folder.

After installing on any platform:

1. Quit Vivaldi completely (all windows) and start it again.
2. *Vivaldi Settings → Appearance → UI Auto-hide*: **turn Vivaldi's own UI
   Auto-hide off**. The Smart Auto-Hide settings are right below it.

### Windows

Double-click **`install\install.cmd`**.

Every Vivaldi update installs a fresh `window.html` without the mod. Either
double-click `install.cmd` again after an update, or let Windows do it:

```powershell
install\install.cmd -RegisterAutoPatch     # once: re-applies at logon and every 2 hours (no admin needed)
```

Other options (can be combined):

```powershell
install\install-without-settings-page.cmd                   # no section in Vivaldi's settings page
install\install.cmd -VivaldiPath "D:\Vivaldi\Application"   # standalone / portable install
install\uninstall.cmd                                       # remove mod + scheduled task
```

If Vivaldi is installed for all users (`C:\Program Files`), run the script as
administrator.

### Linux

Vivaldi lives in `/opt/vivaldi`, so the installer needs `sudo`:

```bash
sudo bash install/install.sh
sudo bash install/install.sh --register-autopatch   # re-apply after every Vivaldi update
```

`--register-autopatch` adds a package-manager hook:

- **apt** (Debian, Ubuntu, Mint …): `/etc/apt/apt.conf.d/99vivaldi-smart-autohide`
- **pacman** (Arch, Manjaro …): `/etc/pacman.d/hooks/vivaldi-smart-autohide.hook`
- **dnf** (Fedora …): needs the `post-transaction-actions` plugin. Without it,
  run the installer again after updates.

### macOS

Your terminal needs permission to change apps: *System Settings → Privacy &
Security → App Management* → enable Terminal (or iTerm …). Then:

```bash
bash install/install.sh
bash install/install.sh --register-autopatch    # LaunchAgent: re-apply when Vivaldi updates
```

Modifying the app bundle breaks Apple's code seal of the bundle. Vivaldi still
starts normally, but if Vivaldi's built-in updater complains, run
`bash install/install.sh --uninstall`, update Vivaldi, then install again. For the
LaunchAgent you may also have to allow `/bin/bash` under *App Management*.

### All installer options

| Windows (`install.cmd …`) | Linux / macOS (`install.sh …`) | |
|---|---|---|
| `-NoSettingsPage` | `--no-settings-page` | no section in Vivaldi's settings page (open the settings by right-clicking any screen edge) |
| `-VivaldiPath <dir>` | `--path <dir>` | unusual install location |
| `-RegisterAutoPatch` | `--register-autopatch` | re-apply automatically after Vivaldi updates |
| `-UnregisterAutoPatch` | `--unregister-autopatch` | remove that again |
| `-Uninstall` (`uninstall.cmd`) | `--uninstall` | remove the mod |

Your settings live in your Vivaldi profile and survive updates and reinstalls.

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
Fixed in 0.8.4. While a toolbar is open, the other edges' trigger zones are
shortened so they don't cover it. Where two closed edges' zones overlap, only one
reacts: by default the edge with the shorter "Show after", or your own order under
*Behaviour → Overlapping trigger zones*.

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

## How it works

Vivaldi's UI is a web page (`window.html`) rendered with React, and mods can add
a script to it. Smart Auto-Hide:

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
  settings. `SmartAutoHide.status().candidates` shows what the mod saw.
- **A bar got stuck:** right afterwards, run `copy(SmartAutoHide.report())` in
  the UI console. It copies the last ~200 decisions (and why a bar stayed open)
  to the clipboard. Please attach it to an issue.
- **Console API:** `SmartAutoHide.status()`, `.report()`, `.set({...})`,
  `.openSettings()`, `.rescan()`, `.reset()`.
- **Layout questions:** run [`tools/diagnose.js`](tools/diagnose.js) in the UI
  console and attach the output.

## Known limitations

- This is an **unofficial mod**. Vivaldi doesn't support JS mods, and a future
  Vivaldi version can break it. The installer keeps a backup
  (`window.html.sah-backup`), and uninstalling restores the original.
- On auto-hidden edges the page is stretched to the window edge, removing the few
  pixels Vivaldi normally leaves next to the panel strip.
- Panels with their own solid background (e.g. Downloads) can't be made
  translucent. While such a panel is open, its edge is shown solid in exactly
  the panel's colour.
- If a toolbar colour doesn't match your theme, please attach
  `copy(SmartAutoHide.report())` to an issue. Its `colors` section shows where
  each colour came from.
- Hiding the macOS window buttons uses an undocumented Vivaldi function
  (`vivaldi.windowPrivate.setControlButtonsPosition`). If a Vivaldi update
  changes it, the buttons simply stay visible. Turn the option off if they end up
  misplaced.
- Settings sync relies on Vivaldi syncing the extension data of its own UI.
  Untested across real devices so far; please report whether it works for you.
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
npm test                            # mod behaviour, ~95 tests in headless Chromium
bash test/installer-test.sh         # Linux/macOS installer
powershell -File test\installer-test.ps1   # Windows installer
```

GitHub Actions runs all of them on Linux, macOS and Windows for every push.
The mod tests run against `test/mock-vivaldi.html`, a simplified copy of
Vivaldi's DOM. They check the logic but don't replace testing in real Vivaldi.
Pull requests are welcome. Please describe your Vivaldi version, OS and toolbar
layout.

## Deutsch – Kurzanleitung

1. Repository als ZIP herunterladen und an einem festen Ort entpacken.
2. Windows: **`install\install.cmd`** doppelklicken. Linux: `sudo bash install/install.sh`.
   macOS: `bash install/install.sh` (vorher dem Terminal unter *Datenschutz &
   Sicherheit → App-Verwaltung* erlauben). Danach Vivaldi komplett neu starten.
3. *Einstellungen → Darstellung → UI Auto-hide*: Vivaldis eigenes Auto-hide
   **ausschalten**. Direkt darunter erscheinen die Smart-Auto-Hide-Einstellungen
   (alternativ: Rechtsklick auf einen Bildschirmrand).
4. Damit Vivaldi-Updates die Mod nicht entfernen, einmalig ausführen:
   `install\install.cmd -RegisterAutoPatch` (Windows) bzw.
   `install.sh --register-autopatch` (Linux mit `sudo`, macOS ohne).

Scrollleiste unter der rechten Auslösezone? In der Karte *Rechts*
**Durchklickbar (Scrollleisten-freundlich)** ankreuzen: Verweilen blendet weiter
ein, Klicken/Mausrad geht (nach dem ersten Klick) an die Webseite.

Einstellungen werden per Vivaldi Sync zwischen Geräten abgeglichen und lassen sich unter
**Sync & Sicherung** in eine Datei exportieren bzw. daraus importieren.

Entfernen: `install\uninstall.cmd` bzw. `install.sh --uninstall`.

## License

[MIT](LICENSE). Not affiliated with Vivaldi Technologies.
