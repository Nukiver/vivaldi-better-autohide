# Better Auto-Hide for Vivaldi

**Auto-hide for Vivaldi's toolbars that doesn't get in your way:** bars open only
when you mean it, close reliably and never get stuck.

> **A note on how this was made, in full honesty:** I did not write a single
> line of this code. The whole project (the mod, the installers, the tests and
> this README) was written by Claude, Anthropic's AI, in one long conversation
> with me. I'm just a guy who was annoyed by Vivaldi's built-in auto-hide. My
> part was describing what I wanted, testing every version in my own browser
> and reporting the bugs I found. Keep that in mind, and feel free to read the
> code before you trust it with your browser: everything the mod does is in two
> files under [`src/`](src/).

## Contents

- [What it does](#what-it-does)
- [Installation](#installation)
- [Tips and troubleshooting](#tips-and-troubleshooting)
- [Good to know](#good-to-know)
- [Deutsch](#deutsch)
- [All details, FAQ and limitations](docs/DETAILS.md)

<!-- TODO: add a screenshot / GIF of the settings and the bars sliding in -->

## What it does

Vivaldi's built-in **UI Auto-hide** opens bars the instant the mouse brushes an
edge, which is annoying with several monitors, and they sometimes stay stuck open.
Better Auto-Hide replaces it:

- **Delays per edge:** just passing by opens nothing. Show/hide delay and trigger
  zone width are adjustable for top, left, right and bottom.
- **Never stuck:** bars hide when you leave the window or click into the page, but
  stay open while you type, use a menu or drag a tab.
- **Looks like Vivaldi:** floating frosted-glass tiles in your theme colour.
- **Corners and scrollbars handled:** you choose which edge wins in a corner, and
  *Click-through* keeps the page's scrollbar usable.
- **Optional keys:** hold one to open a bar instantly, or one to move the trigger
  zones out of the way (to click a scrollbar or anything else behind them).
- **Settings inside Vivaldi**, live in every window, with Vivaldi Sync and file export.

## Installation

Needs Vivaldi **7.9 or newer** on Windows 10/11, Linux (`/opt/vivaldi`) or macOS.
Flatpak and Snap aren't supported.

1. **Code → Download ZIP**, then unpack it somewhere **permanent**.
2. Run the installer:

   | | Install | Keep it after Vivaldi updates (once) |
   |---|---|---|
   | **Windows** | double-click `install\install.cmd` | `install\install.cmd -RegisterAutoPatch` |
   | **Linux** | `sudo bash install/install.sh` | `sudo bash install/install.sh --register-autopatch` |
   | **macOS** | `bash install/install.sh` ¹ | `bash install/install.sh --register-autopatch` |

   ¹ First allow your terminal under *System Settings → Privacy & Security → App Management*.
3. Quit Vivaldi completely and start it again.
4. *Settings → Appearance → UI Auto-hide*: **turn Vivaldi's own auto-hide off**.
   The Better Auto-Hide settings are right below it, or right-click any screen edge.

**Uninstall:** `install\uninstall.cmd` (Windows) or `bash install/install.sh --uninstall`
(Linux: with `sudo`). This also stops the mod from coming back after Vivaldi updates.
More options are in the [details](docs/DETAILS.md#all-installer-options).

## Tips and troubleshooting

- **Opens by accident** → raise *Show after* (600 ms+). **Too sluggish** → try 250 ms.
- **Edge hard to hit** → widen its trigger zone. If it then covers the scrollbar,
  tick **Click-through** for that edge.
- **Bug?** Turn on *Debug mode*, then open an issue with the output of
  `copy(BetterAutoHide.report())` from the UI console (`vivaldi://inspect/#apps`
  → *inspect* below `window.html`). More in the [details](docs/DETAILS.md#troubleshooting).

## Good to know

- This is an **unofficial mod**: a Vivaldi update can break it. It follows Vivaldi's
  [Modding Vivaldi](https://forum.vivaldi.net/topic/10549/modding-vivaldi) guide:
  only `window.html` gets two `<script>` lines (backup included), and uninstalling
  removes them again.
- **Before reporting a bug to Vivaldi**, uninstall the mod and check whether the
  problem is still there, as Vivaldi asks for all mods.
- Used daily on Windows 11. Linux and macOS are tested automatically but less in
  real life, so feedback is very welcome.
- Known limitations: see the [details](docs/DETAILS.md#known-limitations).

## Deutsch

1. **Code → Download ZIP** und an einem **festen Ort** entpacken.
2. Windows: **`install\install.cmd`** doppelklicken. Linux: `sudo bash install/install.sh`.
   macOS: `bash install/install.sh` (vorher das Terminal unter
   *Datenschutz & Sicherheit → App-Verwaltung* erlauben).
3. Vivaldi komplett beenden und neu starten.
4. *Einstellungen → Darstellung → UI Auto-hide*: Vivaldis eigenes Auto-hide
   **ausschalten**. Die Einstellungen der Mod stehen direkt darunter (oder
   Rechtsklick auf einen Bildschirmrand).

Damit Updates die Mod nicht entfernen, einmalig `-RegisterAutoPatch` bzw.
`--register-autopatch` anhängen (siehe Tabelle oben). Entfernen:
`install\uninstall.cmd` bzw. `bash install/install.sh --uninstall` (Linux: mit `sudo`).

## Development and license

`npm install`, then `npm test`. More in the [details](docs/DETAILS.md#development).
Pull requests are welcome. [MIT](LICENSE), not affiliated with Vivaldi Technologies.
