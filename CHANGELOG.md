# Changelog

Versions before 0.8.7.2 were development builds and were not released separately.

## Unreleased

- Fix (installer): uninstalling now also removes the auto-patch (the scheduled task, package
  manager hook or LaunchAgent). Before, `--uninstall` / `-Uninstall` left it in place, and it
  brought the mod back later. `uninstall.cmd` was not affected.
- Fix (installer): `--unregister-autopatch` / `-UnregisterAutoPatch` alone only removes the
  auto-patch. Before, it installed the mod again as well.
- Uninstalling with `--path` / `-VivaldiPath` keeps an auto-patch that belongs to another Vivaldi.
- Fix (Linux/macOS installer): `--path` with a relative folder now also works together with
  `--register-autopatch`.

## 0.8.13 – 2026-12-26

- Fix: the web page moved for a brief moment when a panel was opened or closed (and whenever
  else the mod measured the toolbars again). The page now keeps its size meanwhile. When the
  layout really changes, e.g. an edge is switched on or off, it changes in one step instead of
  up to four.

## 0.8.12 – 2026-12-26

- Fix: with Vivaldi's *Floating Panel* option, an open panel (e.g. Downloads) stayed on the page
  when its bar slid away, until you clicked the page. It now hides and comes back together with
  the bar. A floating panel Vivaldi opens for the first time is noticed right away, too.
- New: the popup of Vivaldi's Downloads *button* belongs to its bar as well. With the mouse on
  it the bar stays open, and when the bar hides, the popup closes with it.
- New: popups covered by an open bar on the **left, right or bottom** move next to it, not only
  those at the top (e.g. the Tab Button / Ctrl+Shift+A with the tab bar on the left). A popup
  stays where it is while the mouse is on it.
- Fix: the edge for downloads is now taken from Vivaldi's own Downloads button. Another button
  with "download" in its name (e.g. an extension) could be mistaken for it.

## 0.8.11 – 2026-12-26

- New: **Downloads**. When a download starts, the edge where Vivaldi shows downloads (the
  panel edge, or a toolbar with a Downloads button) is shown and kept while it runs, then
  hidden 3 s after the last one finished. Moving the mouse onto it or clicking into the page
  ends that early; if so, it shows briefly once the download is done. All of it is adjustable.
  Whether the Downloads panel/popup itself opens stays Vivaldi's setting.
- New: popups that start at the top of the window (e.g. the Tab Button / Ctrl+Shift+A) move
  below the floating top bar while it is open, and back when it closes. Menus opened from
  buttons on the bar are not touched. `BetterAutoHide.snapshot(5)` helps if one is missed.
- Fix: panels floating over the page ("panel as overlay") are now noticed when Vivaldi opens
  them by itself.
- Fix: two Vivaldi windows side by side. A bar no longer stays open when the mouse moves into
  the other window: that window tells the first one right away.
- Fix (macOS): moving from a bar into the page or another window was taken for a window-drag
  area, so the bar stayed open for up to 6 s. Now only a spot that is really on the bar counts.
- Fix: after switching apps or desktops, the edges didn't react until the mouse passed over
  the browser UI. The cause was a key held while Vivaldi lost focus (e.g. the ignore key), whose
  release Vivaldi never saw. Keys and mouse buttons are now forgotten on every focus change.

## 0.8.10 – 2026-12-01

- Changed: the **ignore key** now moves the trigger zones out of the way while held, so
  clicks, dragging and scrolling reach what's behind them (e.g. the page's scrollbar). If
  you let go of the key while still dragging, the zones wait until the mouse button is
  released. When they come back, a resting mouse opens nothing until it moves. Debug mode
  shows such a zone in blue, like click-through. Key presses and releases inside web pages
  now come from Vivaldi's own key events, so releases are noticed right away.
- Fix (macOS): the window buttons reappeared for up to 2 s after every click into a page.
  The mod now reacts to Vivaldi's page-click event and hides them again immediately.

## 0.8.9 – 2026-11-30

- New: *Keep ignoring after release* for the ignore key (optional, global or per edge).
  After you let go of the key, the trigger zones keep ignoring the mouse for this long, then
  work as usual again, even if the mouse rests at the edge.
- Overlapping keys are handled: ignoring wins over the instant-open key (same key, both
  held, or instant key during the release delay). Using the ignore key in a shortcut away
  from the edges starts no release delay. The settings warn when ignore and instant keys
  are the same (more strongly if toolbars open *only* with that key), and that Alt alone can
  open Vivaldi's menu on Windows/Linux.

## 0.8.8 – 2026-11-30

- New: **Ignore key**. While you hold it, the trigger zones ignore the mouse (resting and
  clicking), e.g. to reach a scrollbar, the taskbar or another monitor. Global, or with
  *Choose the ignore key per edge* one key per edge, set in each edge card. Wins over the
  instant-open key, and the settings warn if both are the same.
- Fix (macOS): the window buttons sometimes came back after a click into a web page. The mod
  now hides them again right after focus changes, and checks every 2 s as a safety net
  while they should be hidden. Calls with the window id in another form are recognised too.
  `BetterAutoHide.report()` lists Vivaldi's recent button calls for diagnosis.

## 0.8.7.2 – 2026-11-29 (first release)

- Follows Vivaldi's *Modding Vivaldi* guide more closely: `window.html` now only gets two
  `<script>` lines inside `<body>`. The mod loads its stylesheet itself, so the `<link>`
  line in `<head>` is gone (removed automatically when you install over an older version).
- Docs: how the mod gets along with other mods and the forum's patch scripts, and a note to
  uninstall it before reporting bugs to Vivaldi.
- macOS: the window buttons appeared the moment the top bar *started* sliding in, so they
  floated over the page for the length of the animation. Native buttons can't slide, so they
  now appear the moment the bar has arrived (after the animation time). They still disappear
  immediately when the bar starts sliding out.

## 0.8.6

- Renamed to **Better Auto-Hide for Vivaldi** (repository `vivaldi-better-autohide`).
  Your settings, the auto-patch registration and the file names stay the same, so updating
  is as usual. The console API is now `BetterAutoHide`, with `SmartAutoHide` kept as an
  alias. Exports are named `better-autohide-settings.json`, and older exports still import.
- macOS: the window buttons were too high next to the floating top bar. Vivaldi places them
  only at a few fixed positions, and the mod restored the one for Vivaldi's normal layout.
  *Automatic* now uses the position Vivaldi itself uses for its own UI Auto-hide, whose
  floating bar ours is modelled on. It learns that position whenever Vivaldi's auto-hide is
  on, and uses `autohideHeavyPadding` until then. New picker *Window buttons position*:
  each change previews the top bar for a few seconds. Buttons Vivaldi hides itself (e.g. in
  full screen) stay hidden.
- `BetterAutoHide.report()` now includes the window-button state (`macButtons`).
- Docs: Vivaldi Sync is confirmed working between devices.

## 0.8.5

- Fix: on an open top bar, the thin gap between address bar and bookmarks bar (and the
  tile's padding) belonged to the web page underneath. Resting there closed the bar. An
  open tile now catches the mouse, so its gaps count as the toolbar.
- Fix: moving from that gap (the page) back onto the open bar arrived without a "coming
  from" element, so the mod treated it as entering the window from outside. Near the left
  edge, that armed the left bar, which then took over. Landing on an open bar no longer
  counts as entering the window. The debug view couldn't show this, because no trigger zone
  was involved.
- New: *Hand-over delay* (default 300 ms, under Overlapping trigger zones). Coming straight
  from an open toolbar, or one that just closed, another edge waits this much longer than its
  "Show after", so leaving a bar at a corner doesn't swap bars instantly.
- Docs: shorter README with a table of contents. All installer options, FAQ,
  troubleshooting and limitations moved to `docs/DETAILS.md`.

## 0.8.4

- Fix: overlapping trigger zones. An open toolbar is no longer covered by another edge's
  trigger zone: those zones are shortened by the space the open tile takes, so buttons at the
  ends of a toolbar work. This also ends the flip-flopping between two edges.
- New: *Overlapping trigger zones* (Behaviour). In a corner where two zones overlap, the
  edge with the shorter "Show after" wins (ties: top, right, left, bottom), or choose your
  own order with arrow buttons.
- New (macOS): the window buttons (close, minimize, full screen) hide together with the top
  toolbar. It uses Vivaldi's own `setControlButtonsPosition('hidden')` and restores exactly
  the position Vivaldi asked for. Option, on by default.
- New: *Sync & backup*. Settings travel between devices with Vivaldi Sync
  (`chrome.storage.sync`, newest change wins, a fresh device never overwrites with defaults;
  the sync switch and debug mode stay per device). *Export to file… / Import from file…*
  for a JSON backup. Also available as `SmartAutoHide.exportSettings()` /
  `importSettings(json)`.
- Fix: the README told macOS/Linux users to run `./install/install.sh`, which fails when the
  executable bit is lost (GitHub ZIP). It's now `bash install/install.sh`, and
  `install-without-settings-page.sh` calls install.sh through bash.

## 0.8.3

- New, per edge: **Click-through (scrollbar-friendly)**, for a page scrollbar under the
  trigger zone. Resting the mouse still opens the toolbar. A click, drag, right-click or
  wheel step in the zone never opens it. Instead the zone steps aside for 4 s, so the page
  underneath gets the following input. It comes back right away once the mouse is clearly
  elsewhere. The first click or wheel step only unlocks. For that edge it overrides "Clicking
  the edge shows the toolbar immediately", and the settings say so. Off by default. In debug
  mode the stepped-aside zone shows in blue.

## 0.8.2

- Changed: in a normal (non-maximized) window, leaving the window over an edge no longer
  opens that edge. It's now an option, off by default ("Also open a toolbar when the mouse
  leaves the window over its edge" – useful for the macOS menu bar). Entering the window
  right next to an edge still counts as touching it.
- Fix: the 0.8.1 package was missing the address-bar suggestions fix and the trigger for
  the Downloads-panel notification. Both are included now.
- Fix: a dialog on top of Vivaldi (e.g. "Leave site?" when closing a tab with unsaved
  changes) took the focus, and the tab bar closed. Bars the mouse is on now stay open.
- README: a note on how this project was made.

## 0.8.1

- Fix: address-bar suggestions appeared UNDER the bookmarks bar. Within an edge, the bar
  closest to the window edge is now painted on top, because popups open inward.
- New: when Vivaldi opens a side panel by itself while its edge is hidden (e.g. the
  Downloads panel when a download starts), the edge is shown for 4 s. Moving the mouse
  onto it switches to normal behaviour.
- `SmartAutoHide.report()` now includes a `layout` section (bars, tiles and their big
  inner parts), to track down clipping problems like cut-off panel buttons.
- CI: PSScriptAnalyzer step fixed (it takes one file per call).

## 0.8.0

- Linux and macOS support:
  - new `install.sh` (bash 3.2 compatible) finds Vivaldi in `/opt`, via the `vivaldi`
    command and in `/Applications`
  - `--register-autopatch`: apt / pacman / dnf hook on Linux, LaunchAgent on macOS
  - clear messages for Flatpak/Snap and for missing permissions (sudo, macOS App Management)
  - platform-aware edges: macOS menu bar and top taskbars/panels are not treated as a
    "wall"; reaching into them still opens the top bar
  - Command (macOS) / Super (Linux) as instant-open key; Mac key names in the settings
- Forum request: "open toolbars ONLY while the key is held".
- Normal window: entering the window from outside right next to an edge counts as
  touching it (the trigger strip may lie inside the OS resize border).
- Installers: injected lines always go on lines of their own, so a minified
  `window.html` is handled safely (found by the new installer tests).
- New: installer tests for Linux/macOS (`test/installer-test.sh`) and Windows
  (`test/installer-test.ps1`), GitHub Actions CI on Linux, macOS and Windows.

## 0.7.0

- Colour: every edge now uses the colour of Vivaldi's own auto-hide. It is read from
  Vivaldi's stylesheets, falling back to the theme background (`--colorBg`). Semi-transparent
  inner areas (e.g. a panel) are cleared, so the tile colour is even. Colours are now read
  exactly (previously semi-transparent colours could be off by one).
- Fix (would have been serious): reading Vivaldi's colour inserted a helper element, which
  triggered an endless relayout loop. The mod now ignores changes to its own elements, and
  a test checks that it is idle when nothing changes.
- Normal (non-maximized) window: touching the edge through Windows' resize border now starts
  the open delay (like Vivaldi's own auto-hide). Coming straight back cancels it.
- Switching tabs while the mouse rests on the tab bar keeps it open (click, wheel, Ctrl+Tab).
  A new tab still opens the address bar for typing.
- Settings UI:
  - edge cards fold open and closed, start collapsed, show a one-line summary and remember
    whether they were open
  - per-edge appearance appears only while "Set appearance per edge" is on, and the global
    appearance disappears then; all values are kept
  - "Instant-open key" as keycap buttons (None / Ctrl / Alt / Shift) with an explanation
  - shorter sliders, "Troubleshooting" section, red two-click reset button
  - the "17s" hint moved into the number fields' tooltip

## 0.6.0

- Fix: with long animations, the background tile and the bars drifted apart (tile first in,
  first out). All parts of an edge now slide the same distance as one block, and the tile
  can no longer pick up Vivaldi's own transition or background styles.
- Fix: with a trigger zone wider than the gap and a long animation, a bar could flicker open
  and closed. The trigger zone keeps its full size until the bar has finished sliding in,
  and the watchdog waits for the animation.
- Fix: closing a tab with the middle mouse button closed the tab bar (Vivaldi focuses the next
  page, which looked like a click into the page). Bars the mouse is on now stay open.
- Fix: dark strip at the right window edge. Vivaldi leaves a few px between page and panel
  strip. On auto-hidden edges the page now reaches the window edge.
- Top tile: 1 px more space below the bookmarks bar (now balanced with the space above
  the address bar).

## 0.5.0

- Fix: visible line between address bar and bookmarks bar. Each edge now has ONE
  background tile behind its bars (the bars themselves are transparent), so two
  separately blurred backgrounds no longer meet in the middle.
- Fix: side bars used the page-dependent accent colour with transparent Windows themes.
  They now use the theme background (`--colorBg`); top/bottom keep the accent colour.
- Fix: the panel bar (e.g. Downloads) draws its own solid background. Its edge is now
  shown solid in exactly that colour, the panel gets the tile's rounded corners, and the
  settings show a note.
- Fix: corners facing the window edge are never rounder than the distance from the
  edge, so with 0 px the tile is really flush.
- Fix: on a fresh install (no saved settings) the settings UI failed to open.
- Changed: the appearance (opacity, blur, distance from edge, corner radius, animation) is
  global by default. "Set appearance per edge" turns on per-edge values, and the inactive
  controls are greyed out. Settings from 0.4 are migrated.
- Changed: "only one toolbar at a time" is no longer a setting – it is always on.
- New: `copy(SmartAutoHide.report())` now includes the theme colours and how each edge's
  colour was chosen.

## 0.4.0

- Fix: touching the topmost pixel of a maximized window (Windows treats it as window
  frame) closed the top bar or cancelled opening it. Edges the mouse can't cross now count
  as "on the edge". At the other edges of a maximized window (neighbouring monitor), bars
  still close immediately. In a normal window, the resize border gets a 0.5 s grace period.
- New: only one toolbar at a time (like Vivaldi). Side bars now use the full window height.
- New: floating tile look: gap to the window edge (default 6 px), rounded corners
  (default 10 px). Bars of one edge (address + bookmarks bar) form one tile in one colour,
  without a seam.
- New: opacity and blur per edge (older global values are migrated).
- New: installer option `-NoSettingsPage` / `--no-settings-page` plus
  `install-without-settings-page.cmd/.sh`. It replaces the in-app setting
  "Show these settings in Vivaldi's settings".
- Debug mode: the trigger zone shows yellow while waiting and green while open.
- Backdrop blur now lives in per-edge rules, and is only applied when an edge is translucent.

## 0.3.0

- Fix: settings were effectively per window. They are now global: stored in
  `chrome.storage.local` and pushed live to every open window (BroadcastChannel, with
  storage events and a re-read on window focus as fallbacks).
- Fix: the mod also ran in Vivaldi's separate settings window and hid its title bar
  there. It now only auto-hides in real browser windows; a settings window shows a note.
- Fix: turning Smart Auto-Hide off now restores the normal UI in every window.
- New look: frosted glass like Vivaldi's own auto-hide (opacity 80 %, blur 20 px by default;
  new "Background blur" setting). Solid at 100 % opacity.
- Removed the drop shadow around open bars (looked like an outline).
- Side edges now default to a 6 px trigger zone: 2 px was almost impossible to hit at an
  edge shared with another monitor.
- "Detected" now says "In this window", because the detection is per window.

## 0.2.0

- Fix: side bars (tabs, panels) were not detected when Vivaldi rendered them with 0 px first
  and sized them a moment later (e.g. right after turning off Vivaldi's own UI Auto-hide).
  All candidate bars are now watched for size changes, plus follow-up scans after startup.
- Fix: bars were see-through as overlays (transparent themes / Windows transparency).
  They now get a solid backing in the colour they really had. New setting: toolbar opacity.
- Fix: leaving a non-maximized window did not close bars immediately.
- Fix: window-drag areas inside a bar (empty toolbar space) counted as "mouse left".
- New: anti-stuck timeout – closes a bar the browser still reports as hovered after the mouse
  has not moved for a while (default 6 s, 0 = off). No flicker when resting at the edge.
- New: "Re-detect toolbars" button, `SmartAutoHide.set()`, `SmartAutoHide.report()` with a
  trace of the last decisions for bug reports.
- Fix: Windows installer failed with "The property 'Count' cannot be found" when exactly one
  Vivaldi install folder exists.

## 0.1.0

First version.

- Per-edge auto-hide (top/left/right/bottom) for any toolbar layout
- Open delay, close delay and trigger zone per edge; free number input (`17s`)
- Anti-stuck: window leave/blur, page click, watchdog, Esc
- Typing guard, keyboard reveal, menu and drag & drop holds
- Settings embedded in Vivaldi Settings → Appearance, plus a dialog (right-click a screen edge)
- Windows installer with optional auto re-patch task; experimental Linux/macOS installer
- Playwright behaviour tests against a mock Vivaldi DOM
