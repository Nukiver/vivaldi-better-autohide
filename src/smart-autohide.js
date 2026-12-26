/*!
 * Better Auto-Hide for Vivaldi  –  v0.8.13
 * https://github.com/Nukiver/vivaldi-better-autohide
 * MIT License
 *
 * Replaces Vivaldi's built-in "UI Auto-hide" with
 *   - per-edge open delay (hover intent: just passing by does nothing),
 *   - per-edge close delay (0 ms = hide instantly),
 *   - adjustable trigger zone width,
 *   - robust anti-stuck handling (leaving the window, clicking into the page,
 *     window losing focus, Esc) that never hides a bar you are typing in.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * HOW IT WORKS (short version)
 *
 *  1. scan()    Finds Vivaldi's toolbars (header, address bar, bookmarks bar,
 *               tab bar, panels, status bar), measures where Vivaldi placed them
 *               and assigns each one to the window edge it sits on. Because this
 *               is based on geometry, it works with ANY toolbar layout.
 *
 *  2. CSS       Bars of enabled edges are taken out of the normal layout
 *               (position: fixed at exactly their natural spot) and slid
 *               off-screen. The web page gets the freed space. An attribute such
 *               as <html data-sah-top="open"> slides the bars back in.
 *
 *  3. Strips    Invisible strips (a few px wide) at the window edges detect the
 *               mouse. They are needed because the web page runs in its own
 *               process (<webview>) and sends no mouse events to the browser UI.
 *
 *  4. Per edge  a small state machine:
 *                 idle ──enter strip──▶ armed ──open delay──▶ open
 *                  ▲                      │ (leave strip = cancel)  │ leave bar
 *                  └──────── close delay ◀── closing ◀─────────────┘
 *               plus guards (typing, menus, drag & drop) and a watchdog that
 *               closes bars whose "mouse is over me" state got lost.
 *
 * GROUND RULES (keep Vivaldi happy)
 *  - Never touch React-managed `class` attributes and never move Vivaldi's DOM
 *    nodes. We only add data-sah-* attributes and our own elements.
 *  - Everything is wrapped so that an error in this mod cannot break the UI.
 * ─────────────────────────────────────────────────────────────────────────────
 */
(() => {
  'use strict';

  if (window.BetterAutoHide || window.SmartAutoHide) return; // loaded twice? → do nothing

  /*
   * Our stylesheet sits next to this script. We load it ourselves, so window.html
   * only needs <script> lines inside <body> – the way Vivaldi's "Modding Vivaldi"
   * guide describes JS mods. (Older installs linked it in <head>: reused.)
   */
  const SCRIPT_SRC = (document.currentScript && document.currentScript.src) || '';
  const stylesheetReady = new Promise(resolve => {
    try {
      const done = () => resolve();
      const existing = [...document.querySelectorAll('link[rel="stylesheet"]')]
        .find(l => /(^|\/)smart-autohide\.css([?#]|$)/.test(l.getAttribute('href') || ''));
      const link = existing || document.createElement('link');
      if (existing && existing.sheet) { done(); return; }
      link.addEventListener('load', done, { once: true });
      link.addEventListener('error', () => { console.warn('[BetterAutoHide] smart-autohide.css could not be loaded.'); done(); }, { once: true });
      setTimeout(done, 3000);   // never block the mod for good
      if (!existing) {
        if (!SCRIPT_SRC) { done(); return; }
        link.rel = 'stylesheet';
        link.href = new URL('smart-autohide.css', SCRIPT_SRC).href;
        link.setAttribute('data-sah', 'stylesheet');
        (document.head || document.documentElement).appendChild(link);
      }
    } catch (err) { resolve(); }
  });

  /* ════════════════════════════════════════════════════════════════════════
   * 1. CONSTANTS & DEFAULTS
   * ════════════════════════════════════════════════════════════════════════ */

  const VERSION = '0.8.13';
  const STORAGE_KEY = 'smartAutoHide.settings.v1';
  const SYNC_KEY = 'smartAutoHide.sync.v1';            // copy in chrome.storage.sync (Vivaldi Sync)
  const SAVED_AT_KEY = 'smartAutoHide.savedAt.v1';     // when settings were last changed on THIS device
  const LOCAL_ONLY = ['syncWithVivaldi', 'debug'];     // never synced, exported or imported
  const EDGES = ['top', 'left', 'right', 'bottom'];
  // 'meta' = Command on macOS, Super on Linux (not offered on Windows: the Windows key opens the Start menu).
  const MODIFIERS = ['none', 'ctrl', 'alt', 'shift', 'meta'];
  // Vivaldi's presets for the macOS window buttons (vivaldi.windowPrivate ControlButtonsPosition), plus 'auto'.
  const MAC_POSITIONS = ['auto', 'native', 'lightPadding', 'mediumPadding', 'heavyPadding', 'autohideHeavyPadding'];
  const HTML = document.documentElement;

  /**
   * Toolbars we know about. If one is nested inside another (e.g. the tab bar
   * inside #header when tabs are on top), only the outermost one is used.
   */
  const BARS = [
    { sel: '#header',           name: { en: 'Header / tabs', de: 'Kopfzeile / Tabs' } },
    { sel: '.mainbar',          name: { en: 'Address bar',   de: 'Adressleiste' } },
    { sel: '.bookmark-bar',     name: { en: 'Bookmarks bar', de: 'Lesezeichenleiste' } },
    { sel: '.tabbar-wrapper',   name: { en: 'Tab bar',       de: 'Tableiste' } },
    { sel: '#panels-container', name: { en: 'Panels',        de: 'Panels' } },
    { sel: '#footer',           name: { en: 'Status bar',    de: 'Statusleiste' } },
  ];
  const BAR_SELECTOR = BARS.map(b => b.sel).join(', ');

  /**
   * Heading text of Vivaldi's own "UI Auto-hide" settings section. Our settings
   * are inserted right below it (Settings → Appearance). Add your UI language
   * here if the section does not show up for you.
   */
  const SETTINGS_ANCHOR =
    /auto[\s ‐-―-]*hide|automatisch(?:es)?\s+ausblenden|ausblenden.*automatisch|auto[\s-]*ausblenden/i;

  /** Clicking these inside a bar usually opens a (native) menu → keep the bar open for a moment. */
  const MENU_TRIGGER = '[aria-haspopup], .folder, button.vivaldi, .button-menu';

  /** Classes on #browser that change all the time and do not affect layout. */
  const VOLATILE_BROWSER_CLASSES = new Set(['hasfocus', 'isblurred']);

  const TIMING = {
    WATCHDOG_MS: 250,              // how often open bars are re-checked
    OPEN_GRACE_MS: 450,            // watchdog ignores a bar right after it opened (+ the animation time)
    TYPING_IDLE_MS: 6000,          // "typing" = text field focused AND a key pressed within this time
    MENU_HOLD_MS: 6000,            // max. time a bar stays open after a menu was opened from it
    DRAG_HOLD_MS: 15000,           // max. time a bar stays open during drag & drop
    UI_CLICK_WINDOW_MS: 400,       // page focus this soon after a click in the UI = not a "page click"
    FORCED_CLOSE_COOLDOWN_MS: 400, // after Esc/blur etc. the edge ignores the mouse briefly
    SCAN_DEBOUNCE_MS: 120,
    FOLLOW_UP_SCANS_MS: [300, 1000, 2500], // Vivaldi sizes some bars a moment after rendering them
    WINDOW_EDGE_MARGIN_PX: 8,      // "left the document" this close to an edge = left the window
    NC_HOLD_FALLBACK_MS: 10000,    // max. hold on a window-drag area if the anti-stuck timeout is off
    FRAME_GRACE_MS: 500,           // normal window: pointer on the resize border – wait before closing
    FRAME_EDGE_HOLD_MS: 1500,      // normal window: bar opened from the resize border stays this long without events
    ENTRY_SLACK_PX: 8,             // entering the window this close to a trigger zone counts as touching the edge
    IGNORE_HOLD_COUNTS_MS: 400,    // ignore key held this long → counts as used (release delay applies)
    IGNORE_UNCONFIRMED_MS: 10000,  // without Vivaldi's key events: forget a held key nobody re-confirmed
    MAC_BUTTONS_REASSERT_MS: 2000, // macOS: say "hidden" again this often while the buttons should be hidden
    PASS_THROUGH_MS: 4000,         // click-through edges: how long the trigger zone steps aside after a click/wheel
    PANEL_NOTIFY_MS: 4000,         // a panel Vivaldi opened by itself stays visible this long
    PANEL_SETTLE_MS: 500,          // longer than Vivaldi's own panel animation
    PANEL_STARTUP_MS: 4000,        // panels appearing this soon after the start were open last time – not news
    POPUP_FOCUS_BACK_MS: 300,      // focus arriving this soon after we closed the Downloads popup = Vivaldi handing it back
    DL_KEEP_MAX_MS: 30 * 60 * 1000, // "keep shown while downloading": at most this long
    WINDOW_PING_MS: 300,           // other Vivaldi windows: tell them at most this often that the mouse is here
    TRACE_SIZE: 200,               // entries kept for BetterAutoHide.report()
  };

  /**
   * Extra tile size on the inner side of horizontal edges: Vivaldi's address bar
   * sits 8 px below the tile's top but the bookmarks only 7 px above its bottom –
   * 1 px more makes the tile look balanced.
   */
  const TILE_INNER_PAD = { top: 1, bottom: 1, left: 0, right: 0 };

  /**
   * Value limits. `sliderMax` is the comfortable slider range; the number field
   * next to each slider accepts anything up to `hardMax` (e.g. "17s").
   */
  const LIMITS = {
    delay:   { min: 0, sliderMax: 2000, step: 10, hardMax: 3600000 }, // ms (1 h)
    trigger: { min: 1, sliderMax: 40,   step: 1,  hardMax: 500 },     // px
    anim:    { min: 0, sliderMax: 600,  step: 10, hardMax: 10000 },   // ms
    opacity: { min: 10, sliderMax: 100, step: 5,  hardMax: 100 },     // %
    stale:   { min: 0, sliderMax: 20000, step: 500, hardMax: 3600000 }, // ms (0 = off)
    handoff: { min: 0, sliderMax: 1000, step: 50, hardMax: 10000 },   // ms
    ignoreRelease: { min: 0, sliderMax: 2000, step: 50, hardMax: 60000 }, // ms
    dlHide: { min: 0, sliderMax: 10000, step: 250, hardMax: 600000 },     // ms
    blur:    { min: 0, sliderMax: 40, step: 1, hardMax: 200 },        // px
    gap:     { min: 0, sliderMax: 24, step: 1, hardMax: 200 },        // px
    radius:  { min: 0, sliderMax: 24, step: 1, hardMax: 200 },        // px
  };

  /**
   * Defaults are tuned for multi-monitor setups with a maximized window:
   * the top edge is a "wall" (the mouse stops there) → short delay;
   * left/right edges border other monitors → longer delay so crossing
   * over to the neighbouring screen never opens anything.
   */
  const DEFAULTS = {
    enabled: true,
    zones: {
      top:    { enabled: true, openDelay: 150, closeDelay: 350, triggerSize: 3, clickThrough: false, ignoreModifier: 'none', ignoreReleaseMs: 0 },
      left:   { enabled: true, openDelay: 400, closeDelay: 350, triggerSize: 6, clickThrough: false, ignoreModifier: 'none', ignoreReleaseMs: 0 },
      right:  { enabled: true, openDelay: 450, closeDelay: 400, triggerSize: 6, clickThrough: false, ignoreModifier: 'none', ignoreReleaseMs: 0 },
      bottom: { enabled: true, openDelay: 200, closeDelay: 300, triggerSize: 3, clickThrough: false, ignoreModifier: 'none', ignoreReleaseMs: 0 },
    },
    /**
     * Look of the floating toolbar tile. One global set by default; with
     * lookPerEdge each edge uses its own copy (zones[edge].look).
     *   opacity %, blur px (frosted glass), animationMs, gap px (distance from
     *   the window edge), radius px (rounded corners)
     */
    look: { opacity: 80, blur: 20, animationMs: 160, gap: 6, radius: 10 },
    lookPerEdge: false,
    closeOnWindowLeave: true,
    closeOnPageFocus: true,
    keepOpenWhileTyping: true,
    revealOnFocus: true,
    clickEdgeOpensNow: true,
    openOnEdgeExit: false,   // leaving the window over an edge (resize border, macOS menu bar) opens that edge
    customPriority: false,   // overlapping trigger zones: false = shortest "Show after" wins, true = `priority`
    priority: ['top', 'right', 'left', 'bottom'],   // own order (also the tie-breaker for the delay rule)
    handoffMs: 300,          // after leaving/closing a bar, another edge's open delay starts this much later
    hideMacButtons: true,    // macOS: hide the native window buttons while the top edge is hidden
    macButtonsPosition: 'auto', // macOS: Vivaldi's preset for the buttons while our top bar is shown ('auto' = Vivaldi's own)
    syncWithVivaldi: true,   // share the settings between devices through Vivaldi Sync (per device)
    dlShowOnStart: true,     // a download starts → show the edge where Vivaldi shows downloads
    dlKeepWhileRunning: true,// … and keep it shown until the download has finished
    dlHideAfterMs: 3000,     // … then hide it this long after the last download finished
    dlShowOnFinish: true,    // finished while that edge was hidden → show it briefly
    instantModifier: 'none',
    requireModifier: false,  // forum request: toolbars open ONLY while the instant-open key is held
    ignoreModifier: 'none',  // while held, the trigger zones ignore the mouse (global)
    ignorePerEdge: false,    // true: zones[edge].ignoreModifier instead of ignoreModifier
    ignoreReleaseMs: 0,      // after releasing the ignore key, keep ignoring this long (global)
    staleHoverMs: 6000,      // anti-stuck: close if the mouse "rests" on a bar this long (0 = off)
    debug: false,
  };

  /* ════════════════════════════════════════════════════════════════════════
   * 2. TRANSLATIONS (English + German; add more languages here)
   * ════════════════════════════════════════════════════════════════════════ */

  const STRINGS = {
    en: {
      title: 'Better Auto-Hide',
      intro: 'Per-edge delays for Vivaldi’s toolbars. Changes apply instantly and are saved automatically.',
      nativeWarning: 'Vivaldi’s built-in “UI Auto-hide” is switched on. Please turn it off – Better Auto-Hide pauses while it is active so the two don’t fight.',
      enabled: 'Enable Better Auto-Hide',
      edge_top: 'Top', edge_left: 'Left', edge_right: 'Right', edge_bottom: 'Bottom',
      detected: 'Detected:',
      noBar: 'No toolbar at this edge',
      zoneEnabled: 'Auto-hide this edge',
      openDelay: 'Show after',
      openDelayHint: 'How long the mouse has to rest at the edge. Just passing by (e.g. to another monitor) does nothing.',
      closeDelay: 'Hide after',
      closeDelayHint: '0 = hide immediately when the mouse leaves the toolbar',
      triggerSize: 'Trigger zone',
      triggerSizeHint: 'Width of the invisible strip at the window edge',
      clickThrough: 'Click-through (scrollbar-friendly)',
      clickThroughHint: 'For a page scrollbar (or anything else) under this edge\u2019s trigger zone. Resting the mouse still shows the toolbar, but a click, drag, right-click or mouse-wheel step in the zone never does: the zone steps aside for 4 seconds so the page underneath gets the next clicks and scrolling. Only the very first click or wheel step is used up to unlock it. Overrides \u201cClicking the edge shows the toolbar immediately\u201d for this edge.',
      statusClickThrough: 'click-through',
      beyondSlider: 'Custom value beyond the slider range',
      numberHint: 'Number fields also accept values like “17s” or “1.5 s” – even beyond the slider range.',
      behaviour: 'Behaviour',
      closeOnWindowLeave: 'Hide immediately when the mouse leaves the window (monitor switch) or the window loses focus',
      closeOnPageFocus: 'Hide when clicking into the web page',
      keepOpenWhileTyping: 'Stay open while typing in a toolbar (address bar, search field)',
      revealOnFocus: 'Show a toolbar when it receives keyboard focus (e.g. Ctrl+L)',
      clickEdgeOpensNow: 'Clicking the edge shows the toolbar immediately',
      openOnEdgeExit: 'Also open a toolbar when the mouse leaves the window over its edge (resize border of a normal window, macOS menu bar)',
      instantModifier: 'Instant-open key',
      instantModifierHint: 'Hold this key while the mouse touches an edge and the toolbar opens immediately, without waiting for \u201cShow after\u201d. Only modifier keys are possible: while a web page has focus, the browser UI only learns whether these keys are held.',
      mod_none: 'None', mod_ctrl: 'Ctrl', mod_alt: 'Alt', mod_shift: 'Shift', mod_meta_mac: '\u2318 Command', mod_meta_linux: 'Super',
      mod_ctrl_mac: '\u2303 Control', mod_alt_mac: '\u2325 Option', mod_shift_mac: '\u21e7 Shift',
      requireModifier: 'Open toolbars ONLY while this key is held (no accidental opening at all)',
      requireModifierHint: 'Press the key first, then move to the edge. Clicking the edge and keyboard focus (e.g. Ctrl+L) still work.',
      ignoreModifier: 'Ignore key',
      ignoreModifierHint: 'While you hold this key, the trigger zones get out of the way: clicks, dragging and scrolling reach what\u2019s behind them (e.g. the page\u2019s scrollbar), and nothing opens. If you\u2019re still dragging (mouse button pressed) when you let go of the key, they wait until you release the button. Toolbars that are already open behave as usual.',
      ignorePerEdge: 'Choose the ignore key per edge',
      ignorePerEdgeHint: 'Off: one key for all edges. On: each edge card above gets its own ignore key.',
      ignoreConflict: 'Same key as the instant-open key: ignoring wins.',
      ignoreConflictRequire: 'Same key as the instant-open key, and toolbars open ONLY while that key is held: this edge can\u2019t be opened with the mouse at all.',
      ignoreAltNote: 'Note: pressing Alt on its own can also open Vivaldi\u2019s menu. Ctrl or Shift avoid that.',
      ignoreReleaseMs: 'Keep ignoring after release',
      downloads: 'Downloads',
      downloadsHint: 'Shows the edge where Vivaldi shows downloads (the panel, or a toolbar with a Downloads button). Whether the Downloads panel or popup itself opens is decided by Vivaldi: Settings \u2192 Downloads \u2192 \u201cDisplay Downloads Automatically\u201d. Moving the mouse onto it, or clicking into the page, ends this early.',
      dlShowOnStart: 'Show it when a download starts',
      dlKeepWhileRunning: 'Keep it shown while downloading',
      dlHideAfterMs: 'Hide after the download finished',
      dlShowOnFinish: 'Show it briefly when a download finished',
      ignoreReleaseHint: 'After you let go of the key, the trigger zones stay out of the way this long (0 = right away). When they come back, a resting mouse opens nothing \u2013 move it to use the edge again. Not after a quick shortcut with the same key.',
      statusIgnore: 'ignore',
      statusShow: 'show', statusHide: 'hide', statusOff: 'Off', statusNoBar: 'No toolbar in this window',
      perEdgeActive: 'Each edge above now has its own \u201cAppearance\u201d section. Your global values are kept and come back when you turn this off.',
      troubleshooting: 'Troubleshooting',
      animationMs: 'Animation',
      appearance: 'Appearance',
      barOpacity: 'Opacity',
      barBlur: 'Blur',
      lookHint: 'Opacity 100 % = solid. Below that the page shines through, blurred by \u201cBlur\u201d (0 = no blur).',
      tileGap: 'Distance from edge',
      tileGapHint: 'Toolbars float as a tile this far from the window edges. 0 = flush. Note: the operating system reserves the outermost pixels of a window for its frame / resize border; the mod compensates, but if a bar flickers or closes right at the edge, try 0 px.',
      tileRadius: 'Corner radius',
      tileRadiusHint: 'Corners that face the window edge are never rounder than the distance from the edge \u2013 at 0 px the tile is really flush.',
      lookPerEdge: 'Set appearance per edge',
      lookPerEdgeHint: 'Off: the values below apply to every edge. On: each edge above gets its own appearance.',
      edgeLook: 'Appearance',
      edgeLookOff: 'Uses the global appearance \u2013 turn on \u201cSet appearance per edge\u201d to change it here.',
      solidNote: 'Contains a panel with its own solid background (e.g. Downloads): while it is open this edge is shown solid in that colour, so opacity and blur don\u2019t apply.',
      detectedHere: 'In this window:',
      noBarHere: 'No toolbar at this edge in this window',
      settingsWindow: 'This is a settings window: auto-hide is not applied here, and toolbars are detected in your browser windows. All settings apply to every window.',
      globalHint: 'Settings apply to all Vivaldi windows.',
      staleHoverMs: 'Anti-stuck timeout',
      staleHoverHint: 'Hides a toolbar when the mouse hasn\u2019t moved for this long \u2013 catches cases where the browser never reports that the mouse left. 0 = off.',
      rescan: 'Re-detect toolbars',
      other: 'Other',
      debug: 'Debug mode (highlight trigger zones, log to the UI console)',
      reset: 'Reset to defaults',
      resetConfirm: 'Click again to reset everything',
      rightClickHint: 'Tip: right-click any screen edge to open these settings in a window.',
      priorityHead: 'Overlapping trigger zones',
      syncBackup: 'Sync & backup',
      syncWithVivaldi: 'Sync these settings between devices with Vivaldi Sync',
      syncHint: 'Travels with Vivaldi Sync as extension data, so extensions must be among the data you sync. The newest change wins. This switch and debug mode stay per device; turn it off to keep separate settings on this device.',
      exportBtn: 'Export to file\u2026', importBtn: 'Import from file\u2026',
      exported: 'Saved as better-autohide-settings.json (see your downloads).',
      imported: 'Settings imported.',
      importFailed: 'That is not a Better Auto-Hide settings file.',
      customPriority: 'Choose myself which edge wins where trigger zones overlap',
      priorityHint: 'Where two trigger zones overlap (in a corner), only one edge reacts. Off: the edge with the shorter \u201cShow after\u201d wins (on a tie: top, right, left, bottom); the list shows the resulting order. On: the order of the list, change it with the arrows. An open toolbar is never covered by another edge\u2019s trigger zone.',
      moveUp: 'Move up', moveDown: 'Move down',
      handoffMs: 'Hand-over delay',
      handoffHint: 'Coming straight from an open toolbar (or one that just closed), another edge waits this much longer than its \u201cShow after\u201d. Stops toolbars from swapping instantly when you leave one at a corner.',
      hideMacButtons: 'Hide the macOS window buttons (close, minimize, full screen) together with the top toolbar',
      hideMacButtonsHint: 'Uses Vivaldi\u2019s own switch for these buttons. They come back whenever the top toolbar is shown.',
      macButtonsPosition: 'Window buttons position while the top toolbar is shown',
      macButtonsPositionHint: 'Vivaldi only offers these fixed positions. Pick the one that lines up with your toolbar: each change shows the top toolbar for a few seconds as a preview.',
      macpos_auto: 'Automatic (like Vivaldi\u2019s own auto-hide)', macpos_native: 'Native (title bar)', macpos_lightPadding: 'Light padding',
      macpos_mediumPadding: 'Medium padding', macpos_heavyPadding: 'Heavy padding', macpos_autohideHeavyPadding: 'Auto-hide layout (heavy padding)',
      close: 'Close',
    },
    de: {
      title: 'Better Auto-Hide',
      intro: 'Verzögerungen pro Bildschirmkante für Vivaldis Leisten. Änderungen wirken sofort und werden automatisch gespeichert.',
      nativeWarning: 'Vivaldis eingebautes „UI Auto-hide“ ist eingeschaltet. Bitte ausschalten – solange pausiert Better Auto-Hide, damit sich beide nicht in die Quere kommen.',
      enabled: 'Better Auto-Hide aktivieren',
      edge_top: 'Oben', edge_left: 'Links', edge_right: 'Rechts', edge_bottom: 'Unten',
      detected: 'Erkannt:',
      noBar: 'Keine Leiste an dieser Kante',
      zoneEnabled: 'An dieser Kante automatisch ausblenden',
      openDelay: 'Einblenden nach',
      openDelayHint: 'So lange muss die Maus am Rand verweilen. Nur Vorbeistreifen (z. B. zum Nachbarmonitor) löst nichts aus.',
      closeDelay: 'Ausblenden nach',
      closeDelayHint: '0 = sofort ausblenden, sobald die Maus die Leiste verlässt',
      triggerSize: 'Auslösezone',
      triggerSizeHint: 'Breite des unsichtbaren Streifens am Fensterrand',
      clickThrough: 'Durchklickbar (Scrollleisten-freundlich)',
      clickThroughHint: 'F\u00fcr eine Scrollleiste der Webseite (oder anderes) unter der Ausl\u00f6sezone dieser Kante. Verweilen blendet die Leiste weiterhin ein, aber Klicken, Ziehen, Rechtsklick oder Mausrad in der Zone nie: Die Zone macht 4 Sekunden lang Platz, damit die Webseite darunter die n\u00e4chsten Klicks und das Scrollen bekommt. Nur der allererste Klick bzw. Mausrad-Schritt wird zum Freigeben verbraucht. Hat f\u00fcr diese Kante Vorrang vor \u201eKlick auf den Rand blendet sofort ein\u201c.',
      statusClickThrough: 'durchklickbar',
      beyondSlider: 'Eigener Wert außerhalb des Reglerbereichs',
      numberHint: 'Zahlenfelder akzeptieren auch Werte wie „17s“ oder „1,5 s“ – auch außerhalb des Reglerbereichs.',
      behaviour: 'Verhalten',
      closeOnWindowLeave: 'Sofort ausblenden, wenn die Maus das Fenster verlässt (Monitorwechsel) oder das Fenster den Fokus verliert',
      closeOnPageFocus: 'Ausblenden beim Klick in die Webseite',
      keepOpenWhileTyping: 'Offen lassen, solange ich in einer Leiste tippe (Adressleiste, Suchfeld)',
      revealOnFocus: 'Leiste einblenden, wenn sie den Tastaturfokus bekommt (z. B. Strg+L)',
      clickEdgeOpensNow: 'Klick auf den Rand blendet sofort ein',
      openOnEdgeExit: 'Leiste auch \u00f6ffnen, wenn die Maus das Fenster \u00fcber ihre Kante verl\u00e4sst (Rahmen eines normalen Fensters, macOS-Men\u00fcleiste)',
      instantModifier: 'Sofort-\u00d6ffnen-Taste',
      instantModifierHint: 'Halte diese Taste, w\u00e4hrend die Maus eine Kante ber\u00fchrt, und die Leiste \u00f6ffnet sofort \u2013 ohne \u201eEinblenden nach\u201c abzuwarten. Nur Zusatztasten sind m\u00f6glich: Solange eine Webseite den Fokus hat, erf\u00e4hrt die Browser-Oberfl\u00e4che nur, ob diese Tasten gedr\u00fcckt sind.',
      mod_none: 'Keine', mod_ctrl: 'Strg', mod_alt: 'Alt', mod_shift: 'Umschalt', mod_meta_mac: '\u2318 Command', mod_meta_linux: 'Super',
      mod_ctrl_mac: '\u2303 Control', mod_alt_mac: '\u2325 Option', mod_shift_mac: '\u21e7 Umschalt',
      requireModifier: 'Leisten NUR \u00f6ffnen, solange diese Taste gehalten wird (kein versehentliches \u00d6ffnen mehr)',
      requireModifierHint: 'Erst die Taste dr\u00fccken, dann zur Kante fahren. Klick auf den Rand und Tastaturfokus (z.\u00a0B. Strg+L) funktionieren weiterhin.',
      ignoreModifier: 'Ignorier-Taste',
      ignoreModifierHint: 'Solange du diese Taste h\u00e4ltst, gehen die Ausl\u00f6sezonen aus dem Weg: Klicks, Ziehen und Scrollen erreichen, was dahinter liegt (z.\u00a0B. die Scrollleiste der Seite), und nichts \u00f6ffnet sich. Ziehst du beim Loslassen der Taste noch (Maustaste gedr\u00fcckt), warten sie, bis du die Maustaste losl\u00e4sst. Bereits offene Leisten verhalten sich normal.',
      ignorePerEdge: 'Ignorier-Taste pro Kante festlegen',
      ignorePerEdgeHint: 'Aus: eine Taste f\u00fcr alle Kanten. An: Jede Kanten-Karte oben bekommt ihre eigene Ignorier-Taste.',
      ignoreConflict: 'Gleiche Taste wie die Sofort-\u00d6ffnen-Taste: Ignorieren gewinnt.',
      ignoreConflictRequire: 'Gleiche Taste wie die Sofort-\u00d6ffnen-Taste, und Leisten \u00f6ffnen NUR mit dieser Taste: Diese Kante l\u00e4sst sich mit der Maus gar nicht mehr \u00f6ffnen.',
      ignoreAltNote: 'Hinweis: Alt allein gedr\u00fcckt kann auch Vivaldis Men\u00fc \u00f6ffnen. Strg oder Umschalt vermeiden das.',
      ignoreReleaseMs: 'Nach dem Loslassen weiter ignorieren',
      downloads: 'Downloads',
      downloadsHint: 'Zeigt die Kante, an der Vivaldi Downloads anzeigt (das Panel oder eine Leiste mit Download-Knopf). Ob sich das Download-Panel bzw. -Popup selbst \u00f6ffnet, entscheidet Vivaldi: Einstellungen \u2192 Downloads \u2192 \u201eDownloads automatisch anzeigen\u201c. Maus auf die Leiste bewegen oder in die Seite klicken beendet das vorzeitig.',
      dlShowOnStart: 'Beim Start eines Downloads einblenden',
      dlKeepWhileRunning: 'W\u00e4hrend des Downloads eingeblendet lassen',
      dlHideAfterMs: 'Ausblenden nach Abschluss',
      dlShowOnFinish: 'Nach Abschluss kurz einblenden',
      ignoreReleaseHint: 'Nach dem Loslassen der Taste bleiben die Ausl\u00f6sezonen noch so lange aus dem Weg (0 = sofort). Kommen sie zur\u00fcck, \u00f6ffnet eine ruhende Maus nichts \u2013 erst bewegen. Nicht nach einem kurzen Tastenk\u00fcrzel mit derselben Taste.',
      statusIgnore: 'ignorieren',
      statusShow: 'ein', statusHide: 'aus', statusOff: 'Aus', statusNoBar: 'In diesem Fenster keine Leiste',
      perEdgeActive: 'Jede Kante oben hat jetzt einen eigenen Abschnitt \u201eDarstellung\u201c. Deine globalen Werte bleiben erhalten und gelten wieder, wenn du das ausschaltest.',
      troubleshooting: 'Fehlersuche',
      animationMs: 'Animation',
      appearance: 'Darstellung',
      barOpacity: 'Deckkraft',
      barBlur: 'Unsch\u00e4rfe',
      lookHint: 'Deckkraft 100\u00a0% = deckend. Darunter scheint die Seite durch, weichgezeichnet per \u201eUnsch\u00e4rfe\u201c (0 = keine).',
      tileGap: 'Abstand zum Rand',
      tileGapHint: 'Leisten schweben als Kachel mit diesem Abstand zum Fensterrand. 0 = b\u00fcndig. Hinweis: Das Betriebssystem reserviert die \u00e4u\u00dfersten Pixel eines Fensters f\u00fcr Rahmen bzw. Gr\u00f6\u00dfen\u00e4nderung; die Mod gleicht das aus, aber falls eine Leiste direkt am Rand flackert oder zugeht, probier 0\u00a0px.',
      tileRadius: 'Eckenradius',
      tileRadiusHint: 'Ecken zum Fensterrand hin sind nie runder als der Abstand zum Rand \u2013 bei 0\u00a0px ist die Kachel wirklich b\u00fcndig.',
      lookPerEdge: 'Darstellung pro Kante festlegen',
      lookPerEdgeHint: 'Aus: Die Werte unten gelten f\u00fcr jede Kante. An: Jede Kante oben bekommt ihre eigene Darstellung.',
      edgeLook: 'Darstellung',
      edgeLookOff: 'Nutzt die globale Darstellung \u2013 \u201eDarstellung pro Kante festlegen\u201c einschalten, um sie hier zu \u00e4ndern.',
      solidNote: 'Enth\u00e4lt ein Panel mit eigenem deckenden Hintergrund (z.\u00a0B. Downloads): Solange es offen ist, wird diese Kante deckend in dessen Farbe gezeigt \u2013 Deckkraft und Unsch\u00e4rfe greifen dann nicht.',
      detectedHere: 'In diesem Fenster:',
      noBarHere: 'In diesem Fenster keine Leiste an dieser Kante',
      settingsWindow: 'Dies ist ein Einstellungsfenster: Hier wird nichts ausgeblendet, Leisten werden in deinen Browserfenstern erkannt. Alle Einstellungen gelten f\u00fcr jedes Fenster.',
      globalHint: 'Die Einstellungen gelten f\u00fcr alle Vivaldi-Fenster.',
      staleHoverMs: 'H\u00e4nge-Schutz',
      staleHoverHint: 'Blendet eine Leiste aus, wenn sich die Maus so lange nicht bewegt hat \u2013 f\u00e4ngt F\u00e4lle ab, in denen der Browser das Verlassen nie meldet. 0 = aus.',
      rescan: 'Leisten neu erkennen',
      other: 'Sonstiges',
      debug: 'Debug-Modus (Auslösezonen einfärben, Protokoll in der UI-Konsole)',
      reset: 'Auf Standard zurücksetzen',
      resetConfirm: 'Zum Zurücksetzen von allem erneut klicken',
      rightClickHint: 'Tipp: Rechtsklick auf einen Bildschirmrand öffnet diese Einstellungen als Fenster.',
      priorityHead: '\u00dcberlappende Ausl\u00f6sezonen',
      syncBackup: 'Sync & Sicherung',
      syncWithVivaldi: 'Diese Einstellungen per Vivaldi Sync zwischen Ger\u00e4ten abgleichen',
      syncHint: 'L\u00e4uft \u00fcber Vivaldi Sync als Erweiterungsdaten \u2013 Erweiterungen m\u00fcssen also mit synchronisiert werden. Die neueste \u00c4nderung gewinnt. Dieser Schalter und der Debug-Modus gelten pro Ger\u00e4t; ausschalten, um auf diesem Ger\u00e4t eigene Einstellungen zu behalten.',
      exportBtn: 'In Datei exportieren\u2026', importBtn: 'Aus Datei importieren\u2026',
      exported: 'Als better-autohide-settings.json gespeichert (siehe Downloads).',
      imported: 'Einstellungen importiert.',
      importFailed: 'Das ist keine Better-Auto-Hide-Einstellungsdatei.',
      customPriority: 'Selbst festlegen, welche Kante gewinnt, wo sich Ausl\u00f6sezonen \u00fcberlappen',
      priorityHint: 'Wo sich zwei Ausl\u00f6sezonen \u00fcberlappen (in einer Ecke), reagiert nur eine Kante. Aus: Die Kante mit dem k\u00fcrzeren \u201eEinblenden nach\u201c gewinnt (bei Gleichstand: oben, rechts, links, unten); die Liste zeigt die sich ergebende Reihenfolge. An: die Reihenfolge der Liste, \u00e4nderbar mit den Pfeilen. Eine offene Leiste wird nie von der Ausl\u00f6sezone einer anderen Kante verdeckt.',
      moveUp: 'Nach oben', moveDown: 'Nach unten',
      handoffMs: '\u00dcbergabe-Verz\u00f6gerung',
      handoffHint: 'Kommt die Maus direkt von einer offenen (oder gerade geschlossenen) Leiste, wartet eine andere Kante so viel l\u00e4nger als ihr \u201eEinblenden nach\u201c. Verhindert, dass beim Verlassen einer Leiste an einer Ecke sofort die n\u00e4chste aufspringt.',
      hideMacButtons: 'macOS-Fensterkn\u00f6pfe (Schlie\u00dfen, Minimieren, Vollbild) zusammen mit der oberen Leiste ausblenden',
      hideMacButtonsHint: 'Nutzt Vivaldis eigenen Schalter f\u00fcr diese Kn\u00f6pfe. Sie erscheinen wieder, sobald die obere Leiste eingeblendet wird.',
      macButtonsPosition: 'Position der Fensterkn\u00f6pfe bei eingeblendeter oberer Leiste',
      macButtonsPositionHint: 'Vivaldi bietet nur diese festen Positionen. W\u00e4hle die, die zu deiner Leiste passt: Jede \u00c4nderung blendet die obere Leiste ein paar Sekunden als Vorschau ein.',
      macpos_auto: 'Automatisch (wie Vivaldis eigenes Auto-hide)', macpos_native: 'Nativ (Titelleiste)', macpos_lightPadding: 'Wenig Abstand',
      macpos_mediumPadding: 'Mittlerer Abstand', macpos_heavyPadding: 'Viel Abstand', macpos_autohideHeavyPadding: 'Auto-hide-Layout (viel Abstand)',
      close: 'Schließen',
    },
  };
  const LANG = /^de\b/i.test(navigator.language || '') ? 'de' : 'en';

  /** 'win' | 'mac' | 'linux' – Vivaldi puts the platform on #browser; the user agent is the fallback. */
  function detectPlatform() {
    const b = document.getElementById('browser');
    for (const p of ['mac', 'linux', 'win']) if (b && b.classList.contains(p)) return p;
    const ua = navigator.userAgent;
    return /Mac OS X|Macintosh/.test(ua) ? 'mac' : /Linux|X11|CrOS/.test(ua) ? 'linux' : 'win';
  }
  let PLATFORM = detectPlatform();

  /** Written by the installer (smart-autohide.config.js); e.g. install-without-settings-page.cmd. */
  const CONFIG = window.SmartAutoHideConfig || {};
  const SETTINGS_PAGE = CONFIG.settingsPage !== false;
  const t = key => STRINGS[LANG][key] ?? STRINGS.en[key] ?? key;

  /* ════════════════════════════════════════════════════════════════════════
   * 3. STATE
   * ════════════════════════════════════════════════════════════════════════ */

  let settings = clone(DEFAULTS);
  let browserEl = null;
  let browserClassObserver = null;
  let dynStyle = null;                 // <style> with per-element geometry rules
  let lastLayoutSig = '';
  let scanTimer = 0;
  let scanTimes = [];
  let saveTimer = 0;
  let settingsSyncTimer = 0;
  let watchdog = 0;
  let lastUiPointerDownAt = 0;
  let lastKeyAt = 0;
  let focusAt = 0;
  let uid = 0;
  let inlineUI = null;                 // settings embedded in Vivaldi's settings page
  let dialog = null;                   // floating settings window
  let lastHeadingDebug = '';
  let lastUiPointerAt = 0;             // last real pointer activity anywhere in the browser UI
  let lastCandidates = [];             // what the last scan saw (for status/report)
  const trace = [];                    // ring buffer of decisions (BetterAutoHide.report())
  const uis = new Set();               // all live settings UIs (for refresh)
  const state = { active: false, nativeActive: false, browserWindow: false };

  /** One entry per edge. */
  const zones = Object.fromEntries(EDGES.map(edge => [edge, {
    edge,
    items: [],        // [{ el, bar, r (natural rect), sid, geom }]
    els: [],          // the toolbar elements at this edge
    strip: null,      // our trigger strip element
    state: 'idle',    // 'idle' | 'armed' | 'open' | 'closing'
    timer: 0,
    openedAt: 0,
    holdUntil: 0,
    holdReason: '',
    holdStart: 0,
    suppressUntil: 0,
    requireMove: false,  // after an anti-stuck close: ignore the strip until the mouse really moves
    tile: null,          // our background element behind the bars of this edge
    tileGeom: null,      // its rect + offset
    radii: [0, 0, 0, 0],
    solid: false,        // contains a solid inner panel → no translucency
    colorInfo: null,
    staleSuspected: false,
    lastStayReason: '',
    pointerInside: false, // the mouse is on this edge's bars/strip (per our own events)
    pointerAt: 0,         // last mouse activity there
    closedAt: 0,          // when this edge last closed (hand-over grace for the other edges)
    passTimer: 0,         // click-through: the strip has stepped aside until this timer fires
    ignoreAway: false,    // ignore key: the strip is out of the way (pointer-events: none)
  }]));
  const ZONES = EDGES.map(e => zones[e]);

  /* ════════════════════════════════════════════════════════════════════════
   * 4. SMALL HELPERS
   * ════════════════════════════════════════════════════════════════════════ */

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  /** Every decision goes into a small ring buffer (see report()); the console only in debug mode. */
  function log(...args) {
    const text = args.map(a => (a && typeof a === 'object') ? JSON.stringify(a) : String(a)).join(' ');
    trace.push(`${(performance.now() / 1000).toFixed(2)}s ${text}`);
    if (trace.length > TIMING.TRACE_SIZE) trace.shift();
    if (settings.debug) console.log('%c[BetterAutoHide]', 'color:#d6336c;font-weight:bold', ...args);
  }

  /** Minimal element factory: h('div', { class: 'x', text: 'hi', onclick: fn }, child, …) */
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function isTextEntry(el) {
    if (!el) return false;
    if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') return !/^(button|checkbox|radio|range|submit|reset|color|file|image)$/i.test(el.type);
    return false;
  }

  /** The zone a DOM node belongs to (only bars of enabled edges are tagged). */
  function zoneOf(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!el || !el.closest) return null;
    if (el.classList.contains('sah-strip')) return zones[el.getAttribute('data-edge')]; // a trigger strip is part of its edge
    if (el.classList.contains('sah-tile')) return zones[el.getAttribute('data-sah-tile')] || null; // gaps between the bars of a tile
    const bar = el.closest('[data-sah-zone]');
    return bar ? zones[bar.getAttribute('data-sah-zone')] : null;
  }

  /** For the mouse, the Downloads popup is part of the (shown) bar its button sits on. */
  function pointerZoneOf(node) {
    const zone = zoneOf(node);
    if (zone) return zone;
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!el || !el.closest || !el.closest(DOWNLOADS_POPUP)) return null;
    const owner = downloadsZone();
    return owner && owner.state !== 'idle' ? owner : null;
  }

  /** The appearance that applies to an edge (global unless "per edge" is on). */
  function lookOf(edge) {
    return settings.lookPerEdge ? settings.zones[edge].look : settings.look;
  }

  function canUse(zone) {
    return state.active && settings.zones[zone.edge].enabled && zone.els.length > 0;
  }

  /**
   * The pointer "left the document" (relatedTarget null). That happens when it
   * leaves the window – but ALSO when it moves onto a window-drag area or the
   * invisible resize border of a non-maximized window, both of which Windows
   * treats as "outside". Near an edge we count it as leaving the window.
   */
  function nearWindowEdge(e) {
    const m = TIMING.WINDOW_EDGE_MARGIN_PX;
    return e.clientX <= m || e.clientY <= m || e.clientX >= window.innerWidth - 1 - m || e.clientY >= window.innerHeight - 1 - m;
  }

  function keyHeld(key, e) {
    if (!e) return false;
    switch (key) {
      case 'ctrl': return !!e.ctrlKey;
      case 'alt': return !!e.altKey;
      case 'shift': return !!e.shiftKey;
      case 'meta': return !!e.metaKey;
      default: return false;
    }
  }

  function modifierHeld(e) { return keyHeld(settings.instantModifier, e); }

  /** The ignore key of an edge (global, or per edge). */
  function ignoreKeyOf(edge) {
    return settings.ignorePerEdge ? settings.zones[edge].ignoreModifier : settings.ignoreModifier;
  }

  /**
   * Ignore key held → this edge's trigger zone ignores the mouse (to reach a
   * scrollbar, the taskbar or another monitor). Wins over the instant-open key.
   * Like that key, only modifier keys: while a page has focus, the browser UI
   * only learns from mouse events whether they are held.
   */
  /*
   * Ignore key: while it is held, the edge's trigger strip is taken out of the
   * way (pointer-events: none), so clicks, drags and the wheel reach whatever is
   * behind it – typically the page's scrollbar. It comes back when the key is
   * released (+ the optional release delay), but not while a mouse button is
   * still pressed in the page (dragging that scrollbar). Coming back under a
   * resting mouse opens nothing: the mouse has to move first.
   *
   * Key state comes from mouse/keyboard events in the UI and – while a page has
   * focus – from Vivaldi's tabsPrivate.onKeyboardChanged. Page clicks come from
   * tabsPrivate.onWebviewClickCheck.
   *
   * Overlapping keys:
   *  - ignore key = instant-open key → ignoring wins (the settings warn)
   *  - both held, or the instant key during the release delay → ignoring wins
   *  - the ignore key in a quick shortcut away from the edges → no release delay
   */
  function ignoring(zone, e) {
    if (e) noteKeys(e);
    const key = ignoreKeyOf(zone.edge);
    if (key !== 'none' && keyState[key].held) keyState[key].used = true;   // it really kept an edge shut
    return !!zone.ignoreAway || edgeShouldIgnore(zone);
  }

  /** Should this edge's trigger strip be out of the way right now? */
  function edgeShouldIgnore(zone) {
    const key = ignoreKeyOf(zone.edge);
    if (key === 'none') return false;
    if (keyHeldNow(key)) return true;
    if (ignoreLeft(zone) > 0) return true;
    // Still dragging in the page (e.g. the scrollbar) that was reached through the removed strip.
    return !!(zone.ignoreAway && pageButtonDown());
  }

  /** Optional delay after releasing the ignore key: how long this edge keeps ignoring (ms). */
  function ignoreReleaseOf(edge) {
    return settings.ignorePerEdge ? settings.zones[edge].ignoreReleaseMs : settings.ignoreReleaseMs;
  }
  function ignoreLeft(zone) {
    const key = ignoreKeyOf(zone.edge);
    if (key === 'none' || !keyState[key].releasedAt) return 0;
    return ignoreReleaseOf(zone.edge) - (Date.now() - keyState[key].releasedAt);
  }

  let ignoreTimer = 0;
  /** Take strips out of the way / bring them back. Re-checks itself while any strip is away. */
  function updateIgnore(why) {
    clearTimeout(ignoreTimer);
    ignoreTimer = 0;
    let anyAway = false;
    for (const z of ZONES) {
      if (!z.strip) continue;
      const away = (z.state === 'idle' || z.state === 'armed') && edgeShouldIgnore(z);
      if (away !== !!z.ignoreAway) {
        z.ignoreAway = away;
        z.strip.classList.toggle('sah-ignored', away);
        if (away) {
          if (z.state === 'armed') disarm(z);
          log(z.edge, 'trigger zone out of the way (ignore key)', why || '');
        } else {
          z.requireMove = true;   // back under a resting mouse → nothing happens until it moves
          log(z.edge, 'trigger zone back', why || '');
        }
      }
      anyAway = anyAway || away;
    }
    if (anyAway) {
      let next = 500;
      for (const z of ZONES) { const left = z.ignoreAway ? ignoreLeft(z) : 0; if (left > 0) next = Math.min(next, left + 10); }
      ignoreTimer = setTimeout(() => updateIgnore('re-check'), next);
    }
  }

  /*
   * Modifier keys as last seen. A press counts as "used" (→ release delay) if it
   * kept an edge shut, the page was clicked near such an edge, or it was held
   * longer than a shortcut takes.
   */
  const keyState = {};
  for (const k of MODIFIERS) keyState[k] = { held: false, used: false, pressedAt: 0, releasedAt: 0, confirmedAt: 0, source: '' };
  let keyboardApiSeen = false;   // Vivaldi reports key changes from pages → releases are seen reliably

  function setKeyHeld(k, held, source) {
    const st = keyState[k];
    const now = Date.now();
    st.confirmedAt = now;
    st.source = source;
    if (st.held === held) return false;
    if (held) {
      st.used = false;
      st.pressedAt = now;
    } else {
      if (st.used || now - st.pressedAt >= TIMING.IGNORE_HOLD_COUNTS_MS) st.releasedAt = now;
      st.used = false;
    }
    st.held = held;
    return true;
  }

  /** Held – unless only a mouse event in the UI ever said so and that was long ago (no way to see the release). */
  function keyHeldNow(k) {
    const st = keyState[k];
    if (!st.held) return false;
    if (keyboardApiSeen || st.source !== 'mouse' || Date.now() - st.confirmedAt < TIMING.IGNORE_UNCONFIRMED_MS) return true;
    setKeyHeld(k, false, 'timeout');
    return false;
  }

  function noteKeys(e) {
    if (!e || typeof e.shiftKey !== 'boolean') return;
    const source = String(e.type || '').startsWith('key') ? 'keyboard' : 'mouse';
    let changed = false;
    for (const k of ['ctrl', 'alt', 'shift', 'meta']) changed = setKeyHeld(k, keyHeld(k, e), source) || changed;
    // The mouse near an edge that is being ignored → the key is really in use.
    if (source === 'mouse' && e.clientX != null) {
      for (const z of ZONES) {
        const key = ignoreKeyOf(z.edge);
        if (key !== 'none' && keyState[key].held && edgeDistance(z.edge, e) <= armReach(z)) keyState[key].used = true;
      }
    }
    if (changed) updateIgnore(`${source}: keys changed`);
  }

  /* Mouse buttons inside the web page (Vivaldi's onWebviewClickCheck). */
  const pageMouse = { down: false, at: 0 };
  function pageButtonDown() { return pageMouse.down && Date.now() - pageMouse.at < TIMING.DRAG_HOLD_MS; }

  function onPageClick(down, x, y) {
    announcePresence('page click');
    pageMouse.down = down;
    pageMouse.at = Date.now();
    if (down && x != null && y != null) {
      // Clicked near an edge whose strip is out of the way (its scrollbar …) → the ignore key is in use.
      const offset = (document.querySelector('.webpageview.active webview, webview') || document.body).getBoundingClientRect();
      for (const z of ZONES) {
        if (!z.ignoreAway) continue;
        const reach = settings.zones[z.edge].triggerSize + 24;
        const near = [[x, y], [x + offset.left, y + offset.top]].some(([cx, cy]) => edgeDistance(z.edge, { clientX: cx, clientY: cy }) <= reach);
        if (near) keyState[ignoreKeyOf(z.edge)].used = true;
      }
    }
    if (!down) updateIgnore('mouse button released in the page');
    reassertMacButtonsSoon(down ? 'page click' : 'page click released');
  }

  const KEYCODE_MODIFIER = { 16: 'shift', 17: 'ctrl', 18: 'alt', 91: 'meta', 92: 'meta', 93: 'meta', 224: 'meta' };

  /** Vivaldi's own events for what happens inside web pages (absent in tests / other builds → ignored). */
  function wireVivaldiEvents() {
    let tp = null;
    try { tp = window.vivaldi && window.vivaldi.tabsPrivate; } catch (_) { /* no API */ }
    if (!tp) return;
    const mine = id => id == null || windowId() === null || String(id) === String(windowId());
    try {
      if (tp.onWebviewClickCheck) tp.onWebviewClickCheck.addListener((wid, down, button, x, y) => { if (mine(wid)) onPageClick(!!down, x, y); });
    } catch (err) { log('onWebviewClickCheck unavailable', String(err)); }
    try {
      if (tp.onKeyboardChanged) {
        tp.onKeyboardChanged.addListener((wid, down, modifiers, code) => {
          const k = KEYCODE_MODIFIER[code];
          if (!mine(wid) || !k) return;
          keyboardApiSeen = true;
          if (setKeyHeld(k, !!down, 'vivaldi')) updateIgnore(`${k} ${down ? 'pressed' : 'released'} (page)`);
        });
      }
    } catch (err) { log('onKeyboardChanged unavailable', String(err)); }
  }

  /** "250", "250ms", "1.5s", "1,5 s", "17 sek", "2min" → milliseconds (or null if invalid). */
  function parseDuration(raw, lim) {
    const m = String(raw).trim().toLowerCase().replace(',', '.')
      .match(/^(\d+(?:\.\d+)?|\.\d+)\s*(ms|s|sec|secs|seconds?|sek|sekunden?|min|m)?$/);
    if (!m) return null;
    let v = parseFloat(m[1]);
    const unit = m[2] || 'ms';
    if (unit === 'min' || unit === 'm') v *= 60000;
    else if (unit !== 'ms') v *= 1000;
    v = Math.round(v);
    return v >= lim.min && v <= lim.hardMax ? v : null;
  }

  /** "3", "3px", "3.4 px" → whole pixels (or null if invalid). */
  function parsePx(raw, lim) {
    const m = String(raw).trim().toLowerCase().replace(',', '.').match(/^(\d+(?:\.\d+)?)\s*(px)?$/);
    if (!m) return null;
    const v = Math.round(parseFloat(m[1]));
    return v >= lim.min && v <= lim.hardMax ? v : null;
  }

  /** "80", "80%", "80 %" → percent (or null if invalid). */
  function parsePercent(raw, lim) {
    const m = String(raw).trim().replace(',', '.').match(/^(\d+(?:\.\d+)?)\s*%?$/);
    if (!m) return null;
    const v = Math.round(parseFloat(m[1]));
    return v >= lim.min && v <= lim.hardMax ? v : null;
  }

  /* ── Colours: what does a toolbar look like on its normal background? ── */

  const colorCtx = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    return c.getContext('2d', { willReadFrequently: true });
  })();

  /** Any CSS colour → {r,g,b,a} (via canvas, so every colour syntax works). null if invalid/empty. */
  function toRGBA(css) {
    if (!css) return null;
    // Exact path for what browsers return from getComputedStyle: rgb()/rgba() (no rounding).
    const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(css.trim());
    if (m) {
      let a = m[4] === undefined ? 1 : parseFloat(m[4]);
      if (m[4] && m[4].endsWith('%')) a /= 100;
      return { r: +m[1], g: +m[2], b: +m[3], a };
    }
    if (!colorCtx) return null;
    // Anything else (hex, names, color(...)) via canvas – precise enough for opaque colours.
    const sentinel = '#010203';
    colorCtx.fillStyle = sentinel;
    colorCtx.fillStyle = css;
    if (colorCtx.fillStyle === sentinel && !/^#010203$/i.test(css.trim())) return null;
    colorCtx.clearRect(0, 0, 1, 1);
    colorCtx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = colorCtx.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: a / 255 };
  }

  function bgOf(el) { return toRGBA(getComputedStyle(el).backgroundColor); }

  /** A colour from Vivaldi's theme variables (first one that is set). */
  function themeColor(names) {
    const vars = browserEl ? getComputedStyle(browserEl) : null;
    for (const name of names) {
      const c = vars && toRGBA(vars.getPropertyValue(name).trim());
      if (c && c.a > 0.5) return { r: c.r, g: c.g, b: c.b, source: `theme ${name}` };
    }
    const dark = browserEl && /\b(theme-dark|bg-dark)\b/.test(browserEl.className);
    return dark ? { r: 43, g: 43, b: 43, source: 'default dark' } : { r: 245, g: 245, b: 245, source: 'default light' };
  }

  /**
   * Runs while our overrides are OFF (natural layout): remembers a bar's own
   * background and whether it contains a big inner part with its own SOLID
   * background (e.g. the Downloads panel) – we can't make that translucent.
   */
  function captureNaturalColors(it) {
    it.ownBg = bgOf(it.el);
    it.inner = null;
    it.clear = [];   // big inner parts with a SEMI-transparent background → cleared, so the tile colour is even
    const area = it.r.width * it.r.height;
    const walk = (el, depth) => {
      for (const ch of [...el.children].slice(0, 40)) {
        if (it.inner) return;
        if (ch.classList.contains('sah-tile')) continue;
        const r = ch.getBoundingClientRect();
        if (r.width * r.height < area * 0.6) continue;     // only parts that fill most of the bar
        const c = bgOf(ch);
        if (c && c.a >= 0.95) { it.inner = { el: ch, color: c, r }; return; }
        if (c && c.a > 0.01) it.clear.push(ch);
        if (depth < 3) walk(ch, depth + 1);
      }
    };
    walk(it.el, 1);
  }

  /*
   * The colour Vivaldi's OWN auto-hide gives its floating bars – read from
   * Vivaldi's stylesheets (rules mentioning "auto-hide"), so we match the
   * theme exactly instead of guessing. Values like var(--colorBgAlphaBlur)
   * are resolved with a hidden probe element inside #browser.
   */
  let vivaldiLook = null;        // { color: {r,g,b,a}, blur, selector } or null
  let vivaldiRules = [];         // for report()

  function readVivaldiAutoHideLook() {
    vivaldiRules = [];
    const found = [];
    const walk = rules => {
      for (const r of rules) {
        if (r.cssRules && r.cssRules.length) walk(r.cssRules);
        if (!r.selectorText || !r.style || !/auto-?hide/i.test(r.selectorText)) continue;
        const bg = r.style.getPropertyValue('background-color') || r.style.getPropertyValue('background');
        const backdrop = r.style.getPropertyValue('backdrop-filter');
        if (bg || backdrop) found.push({ selector: r.selectorText.slice(0, 160), bg, backdrop });
      }
    };
    for (const sheet of document.styleSheets) {
      const owner = sheet.ownerNode;
      if (sheet.disabled || (owner && (owner === dynStyle || /smart-autohide/.test(sheet.href || '')))) continue;
      try { walk(sheet.cssRules); } catch (err) { /* stylesheet not readable */ }
    }
    vivaldiRules = found.slice(0, 30);
    vivaldiLook = null;
    if (!found.length || !browserEl) return;
    const probe = h('div', { class: 'sah-probe', 'aria-hidden': 'true', style: 'position:absolute;visibility:hidden;pointer-events:none;width:1px;height:1px' });
    browserEl.appendChild(probe);
    const resolved = [];
    for (const f of found) {
      if (!f.bg) continue;
      probe.style.background = '';
      probe.style.background = f.bg;
      const c = bgOf(probe);
      if (c && c.a > 0.05) {
        const blur = /blur\(\s*([\d.]+)px/.exec(f.backdrop || '');
        resolved.push({ color: c, blur: blur ? parseFloat(blur[1]) : null, selector: f.selector, value: f.bg });
      }
    }
    probe.remove();
    const preferred = /mainbar|toolbar|header|panel|tabbar|tabs-container|bookmark/i;
    vivaldiLook = resolved.find(r => preferred.test(r.selector)) || resolved[0] || null;
  }

  /**
   * The colour of an edge's tile – the same for every edge, like Vivaldi:
   *  1. a solid inner panel → exactly its colour, shown solid;
   *  2. the colour Vivaldi's own auto-hide uses (read from its stylesheets);
   *  3. the theme background colour (--colorBg).
   */
  function zoneColor(zone) {
    const items = zone.items.filter(it => it.sid && it.el.isConnected);
    if (!items.length) return null;
    const withInner = items.find(it => it.inner);
    if (withInner) {
      const c = withInner.inner.color;
      return { r: c.r, g: c.g, b: c.b, solid: true, source: `solid inner part of ${withInner.bar.sel}` };
    }
    if (vivaldiLook) {
      const c = vivaldiLook.color;
      return { r: c.r, g: c.g, b: c.b, solid: false, source: `Vivaldi auto-hide style (${vivaldiLook.value})` };
    }
    const c = themeColor(['--colorBg', '--colorBgDark']);
    return { r: c.r, g: c.g, b: c.b, solid: false, source: c.source };
  }

  /** Paints an edge's tile (colour × opacity). Cheap; runs on every open (accent colours change per page). */
  function updateTile(zone) {
    if (!zone.tile) return;
    const c = zoneColor(zone);
    if (!c) return;
    const alpha = c.solid ? 1 : lookOf(zone.edge).opacity / 100;
    const css = `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${alpha})`;
    zone.tile.style.setProperty('--sah-bg', css);
    zone.colorInfo = { color: css, source: c.source };
  }

  /* ════════════════════════════════════════════════════════════════════════
   * 5. SETTINGS: load / sanitize / save / update
   * ════════════════════════════════════════════════════════════════════════ */

  function clampNumber(v, lim, fallback) {
    v = Number(v);
    return Number.isFinite(v) ? Math.min(lim.hardMax, Math.max(lim.min, Math.round(v))) : fallback;
  }

  /** Accepts anything (old versions, hand-edited JSON …) and returns valid settings. */
  function sanitize(raw) {
    const s = clone(DEFAULTS);
    if (!raw || typeof raw !== 'object') raw = {};   // fresh install: build everything from the defaults
    for (const k of Object.keys(DEFAULTS)) {
      if (typeof DEFAULTS[k] === 'boolean' && typeof raw[k] === 'boolean') s[k] = raw[k];
    }
    if (MODIFIERS.includes(raw.instantModifier)) s.instantModifier = raw.instantModifier;
    if (MAC_POSITIONS.includes(raw.macButtonsPosition)) s.macButtonsPosition = raw.macButtonsPosition;
    // Own zone order: must name every edge exactly once.
    if (Array.isArray(raw.priority) && raw.priority.length === EDGES.length && EDGES.every(e => raw.priority.includes(e))) {
      s.priority = raw.priority.slice();
    }
    if (s.instantModifier === 'meta' && detectPlatform() === 'win') s.instantModifier = 'none';
    if (MODIFIERS.includes(raw.ignoreModifier)) s.ignoreModifier = raw.ignoreModifier;
    if (s.ignoreModifier === 'meta' && detectPlatform() === 'win') s.ignoreModifier = 'none';
    s.ignorePerEdge = typeof raw.ignorePerEdge === 'boolean' ? raw.ignorePerEdge : DEFAULTS.ignorePerEdge;
    s.ignoreReleaseMs = clampNumber(raw.ignoreReleaseMs, LIMITS.ignoreRelease, DEFAULTS.ignoreReleaseMs);
    s.dlHideAfterMs = clampNumber(raw.dlHideAfterMs, LIMITS.dlHide, DEFAULTS.dlHideAfterMs);
    for (const k of ['dlShowOnStart', 'dlKeepWhileRunning', 'dlShowOnFinish']) s[k] = typeof raw[k] === 'boolean' ? raw[k] : DEFAULTS[k];
    // Appearance. Older versions: animationMs/tileGap/tileRadius were global and
    // opacity/blur lived per edge (0.4) or globally as barOpacity/barBlur (0.3).
    const rl = raw.look || {};
    const rtop = (raw.zones && raw.zones.top) || {};
    const L = DEFAULTS.look;
    s.look = {
      opacity: clampNumber(rl.opacity ?? rtop.opacity ?? raw.barOpacity, LIMITS.opacity, L.opacity),
      blur: clampNumber(rl.blur ?? rtop.blur ?? raw.barBlur, LIMITS.blur, L.blur),
      animationMs: clampNumber(rl.animationMs ?? raw.animationMs, LIMITS.anim, L.animationMs),
      gap: clampNumber(rl.gap ?? raw.tileGap, LIMITS.gap, L.gap),
      radius: clampNumber(rl.radius ?? raw.tileRadius, LIMITS.radius, L.radius),
    };
    s.lookPerEdge = typeof raw.lookPerEdge === 'boolean' ? raw.lookPerEdge : DEFAULTS.lookPerEdge;

    s.staleHoverMs = clampNumber(raw.staleHoverMs, LIMITS.stale, DEFAULTS.staleHoverMs);
    s.handoffMs = clampNumber(raw.handoffMs, LIMITS.handoff, DEFAULTS.handoffMs);
    for (const e of EDGES) {
      const rz = (raw.zones && raw.zones[e]) || {};
      const dz = DEFAULTS.zones[e];
      s.zones[e] = {
        enabled: typeof rz.enabled === 'boolean' ? rz.enabled : dz.enabled,
        openDelay: clampNumber(rz.openDelay, LIMITS.delay, dz.openDelay),
        closeDelay: clampNumber(rz.closeDelay, LIMITS.delay, dz.closeDelay),
        triggerSize: clampNumber(rz.triggerSize, LIMITS.trigger, dz.triggerSize),
        clickThrough: typeof rz.clickThrough === 'boolean' ? rz.clickThrough : dz.clickThrough,
        ignoreModifier: MODIFIERS.includes(rz.ignoreModifier) ? rz.ignoreModifier : dz.ignoreModifier,
        ignoreReleaseMs: clampNumber(rz.ignoreReleaseMs, LIMITS.ignoreRelease, dz.ignoreReleaseMs),
      };
      if (s.zones[e].ignoreModifier === 'meta' && detectPlatform() === 'win') s.zones[e].ignoreModifier = 'none';
      const zl = rz.look || {};
      s.zones[e].look = {
        opacity: clampNumber(zl.opacity ?? rz.opacity, LIMITS.opacity, s.look.opacity),
        blur: clampNumber(zl.blur ?? rz.blur, LIMITS.blur, s.look.blur),
        animationMs: clampNumber(zl.animationMs, LIMITS.anim, s.look.animationMs),
        gap: clampNumber(zl.gap, LIMITS.gap, s.look.gap),
        radius: clampNumber(zl.radius, LIMITS.radius, s.look.radius),
      };
    }
    return s;
  }

  function loadSettings() {
    try { return sanitize(JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')); }
    catch (err) { console.warn('[BetterAutoHide] Could not read settings, using defaults.', err); return clone(DEFAULTS); }
  }

  /*
   * Settings are GLOBAL: one copy for all Vivaldi windows.
   *   - chrome.storage.local  = source of truth (shared by all windows, survives updates)
   *   - localStorage          = synchronous copy for a flicker-free start
   *   - BroadcastChannel      = instant live updates while you drag a slider
   *   - chrome.storage.onChanged / 'storage' event / window focus = fallbacks
   * Every path ends in receiveSettings(), which ignores values it already has.
   */
  const chromeStorage = (() => {
    try { return (window.chrome && chrome.storage && chrome.storage.local) ? chrome.storage.local : null; }
    catch (err) { return null; }
  })();
  const channel = (() => {
    try { return new BroadcastChannel('smart-autohide-settings'); } catch (err) { return null; }
  })();

  function queueSave() {
    const json = JSON.stringify(settings);
    try { if (channel) channel.postMessage(json); } catch (err) { /* ignore */ }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(STORAGE_KEY, json); }
      catch (err) { console.warn('[BetterAutoHide] Could not save settings (localStorage).', err); }
      try { if (chromeStorage) chromeStorage.set({ [STORAGE_KEY]: json }); }
      catch (err) { console.warn('[BetterAutoHide] Could not save settings (chrome.storage).', err); }
    }, 200);
    // Only a change of the shared part counts as "changed on this device" (not the sync switch or debug mode).
    const shared = JSON.stringify(portable(settings));
    if (shared !== lastShared) {
      lastShared = shared;
      setSavedAt(Date.now());
      queueSyncPush();
    }
  }

  /*
   * Vivaldi Sync. chrome.storage.sync is the "extension settings" data that
   * Chromium-based sync carries between devices – Vivaldi Sync included. We
   * keep ONE item there: { savedAt, settings } (without the per-device keys).
   * The newest change wins:
   *   - a local change is pushed (debounced: sync allows ~120 writes/minute)
   *   - an incoming copy that is newer than our last change is adopted
   * A device that never changed anything never pushes – a fresh install must
   * not overwrite the other devices' settings with defaults before the synced
   * copy has arrived.
   */
  const syncStorage = (() => {
    try { return (window.chrome && chrome.storage && chrome.storage.sync) ? chrome.storage.sync : null; }
    catch (err) { return null; }
  })();
  let syncPushTimer = 0;
  const syncState = { pushedAt: 0, adoptedAt: 0, error: '' };
  let lastShared = '';   // JSON of portable(settings) as last saved/received

  function getSavedAt() {
    try { return Number(localStorage.getItem(SAVED_AT_KEY)) || 0; } catch (err) { return 0; }
  }
  function setSavedAt(ts) {
    try { localStorage.setItem(SAVED_AT_KEY, String(ts)); } catch (err) { /* ignore */ }
  }

  /** The part of the settings that is shared (sync, export). */
  function portable(st) {
    const out = clone(st);
    for (const k of LOCAL_ONLY) delete out[k];
    return out;
  }

  /** Adopt shared settings, keeping this device's own keys. */
  function withLocalKeys(shared) {
    const merged = sanitize(shared);
    for (const k of LOCAL_ONLY) merged[k] = settings[k];
    return merged;
  }

  function queueSyncPush() {
    if (!syncStorage || !settings.syncWithVivaldi) return;
    clearTimeout(syncPushTimer);
    syncPushTimer = setTimeout(syncPush, 2000);
  }

  function syncPush() {
    syncPushTimer = 0;
    if (!syncStorage || !settings.syncWithVivaldi) return;
    const item = { savedAt: getSavedAt() || Date.now(), settings: portable(settings) };
    try {
      syncStorage.set({ [SYNC_KEY]: JSON.stringify(item) }, () => {
        const err = window.chrome && chrome.runtime && chrome.runtime.lastError;
        syncState.error = err ? String(err.message || err) : '';
        if (!err) syncState.pushedAt = item.savedAt;
        log('sync', err ? `push failed: ${syncState.error}` : 'pushed to Vivaldi Sync');
      });
    } catch (err) { syncState.error = String(err && err.message || err); }
  }

  /** Compare with the synced copy: adopt it if newer, push ours if newer. */
  function syncPull(source) {
    if (!syncStorage || !settings.syncWithVivaldi) return;
    try {
      syncStorage.get(SYNC_KEY, res => syncReceive(res && res[SYNC_KEY], source, true));
    } catch (err) { syncState.error = String(err && err.message || err); }
  }

  function syncReceive(raw, source, mayPush) {
    if (!settings.syncWithVivaldi) return;
    let item = null;
    try { item = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (err) { item = null; }
    const local = getSavedAt();
    if (!item || typeof item !== 'object' || !item.settings || typeof item.settings !== 'object') {
      // Nothing synced yet: share ours – but only if this device ever changed something.
      if (mayPush && local) syncPush();
      return;
    }
    const remote = Number(item.savedAt) || 0;
    if (remote > local) {
      setSavedAt(remote);
      syncState.adoptedAt = remote;
      const next = withLocalKeys(item.settings);
      if (JSON.stringify(next) === JSON.stringify(settings)) return;
      const before = enabledSignature(settings);
      settings = next;
      lastShared = JSON.stringify(portable(next));
      const json = JSON.stringify(next);
      try { localStorage.setItem(STORAGE_KEY, json); } catch (err) { /* ignore */ }
      try { if (chromeStorage) chromeStorage.set({ [STORAGE_KEY]: json }); } catch (err) { /* ignore */ }
      try { if (channel) channel.postMessage(json); } catch (err) { /* ignore */ }
      log('sync', 'settings adopted from Vivaldi Sync', source);
      applyAll(enabledSignature(settings) !== before);
    } else if (mayPush && local > remote) {
      syncPush();
    }
  }

  /* ── Export / import (a JSON file) ───────────────────────────────────── */

  function exportSettings() {
    return JSON.stringify({ app: 'better-autohide', version: VERSION, exportedAt: new Date().toISOString(), settings: portable(settings) }, null, 2);
  }

  /** Throws on anything that isn't one of our files. */
  function importSettings(text) {
    const data = typeof text === 'string' ? JSON.parse(text) : text;
    if (!data || !['better-autohide', 'smart-autohide'].includes(data.app) || !data.settings || typeof data.settings !== 'object') throw new Error('not a settings file');
    update(st => {
      const next = withLocalKeys(data.settings);
      for (const k of Object.keys(next)) st[k] = next[k];
    });
    log('settings imported', data.version || '');
  }

  function downloadExport() {
    const blob = new Blob([exportSettings()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: 'better-autohide-settings.json', style: 'display:none' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  /** New settings from another window (or storage). */
  function receiveSettings(raw, source) {
    let parsed = raw;
    try { if (typeof raw === 'string') parsed = JSON.parse(raw); } catch (err) { return; }
    if (!parsed || typeof parsed !== 'object') return;
    const next = sanitize(parsed);
    if (JSON.stringify(next) === JSON.stringify(settings)) return;
    const before = enabledSignature(settings);
    settings = next;
    lastShared = JSON.stringify(portable(next));
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch (err) { /* ignore */ }
    log('settings updated from', source);
    applyAll(enabledSignature(settings) !== before);
  }

  /** Re-read the shared copy (startup, window focus). */
  function pullSettings(source) {
    if (chromeStorage) {
      try {
        chromeStorage.get(STORAGE_KEY, res => {
          const v = res && res[STORAGE_KEY];
          if (v) receiveSettings(v, source);
          else chromeStorage.set({ [STORAGE_KEY]: JSON.stringify(settings) }); // first run: migrate
        });
        return;
      } catch (err) { /* fall through */ }
    }
    try { const v = localStorage.getItem(STORAGE_KEY); if (v) receiveSettings(v, source); } catch (err) { /* ignore */ }
  }

  function wireSettingsSync() {
    if (channel) channel.onmessage = e => receiveSettings(e.data, 'other window');
    if (chromeStorage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes[STORAGE_KEY] && changes[STORAGE_KEY].newValue) {
          receiveSettings(changes[STORAGE_KEY].newValue, 'chrome.storage');
        }
      });
    }
    window.addEventListener('storage', e => { if (e.key === STORAGE_KEY && e.newValue) receiveSettings(e.newValue, 'localStorage'); });
    window.addEventListener('focus', () => { pullSettings('window focus'); syncPull('window focus'); });
    if (syncStorage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'sync' && changes[SYNC_KEY] && changes[SYNC_KEY].newValue) syncReceive(changes[SYNC_KEY].newValue, 'Vivaldi Sync', false);
      });
    }
  }

  /** Anything that changes the layout or the generated CSS → needs a rescan. */
  function enabledSignature(s) {
    // Opacity alone only recolours the tile (no rescan) – unless it crosses 100 % (blur on/off).
    return JSON.stringify([s.enabled, ...EDGES.map(e => {
      const l = s.lookPerEdge ? s.zones[e].look : s.look;
      return [s.zones[e].enabled, l.blur, l.opacity < 100, l.animationMs, l.gap, l.radius];
    })]);
  }

  /** The one way settings are changed: update(s => { s.zones.top.openDelay = 200; }) */
  function update(mutator) {
    const before = enabledSignature(settings);
    const next = clone(settings);
    mutator(next);
    settings = sanitize(next);
    queueSave();
    applyAll(enabledSignature(settings) !== before);
  }

  function resetSettings() {
    update(s => { const d = clone(DEFAULTS); for (const k of Object.keys(d)) s[k] = d[k]; });
  }

  /** Pushes the current settings into the page (CSS variables, attributes, layout). */
  function applyAll(rescan) {
    computeActive();
    HTML.toggleAttribute('data-sah-debug', !!settings.debug && state.active);
    for (const e of EDGES) HTML.style.setProperty(`--sah-gap-${e}`, `${lookOf(e).gap}px`);
    for (const e of EDGES) HTML.style.setProperty(`--sah-trigger-${e}`, `${settings.zones[e].triggerSize}px`);
    for (const z of ZONES) if (z.state !== 'idle' && !canUse(z)) closeZone(z, true, 'disabled');
    if (rescan) scan('settings');
    else for (const z of ZONES) updateTile(z);
    layoutStrips();
    syncMacButtons();
    refreshUIs();
    queueSettingsSync();
  }

  /**
   * The mod is loaded into EVERY Vivaldi window, including a separate settings
   * window. Only real browser windows (tabs, panels or an address field) get
   * auto-hide; elsewhere we only show the settings.
   */
  function isBrowserWindow() {
    return !!document.querySelector('#tabs-container, .tab-strip, #panels-container, .UrlBar-AddressField');
  }

  function computeActive() {
    PLATFORM = detectPlatform();
    state.nativeActive = detectNativeAutoHide();
    state.browserWindow = isBrowserWindow();
    state.active = !!settings.enabled && !state.nativeActive && state.browserWindow;
  }

  /** Vivaldi marks its own auto-hide state on #browser (e.g. "auto-hide-off"). */
  function detectNativeAutoHide() {
    if (!browserEl) return false;
    return [...browserEl.classList].some(c => c.startsWith('auto-hide') && c !== 'auto-hide-off');
  }

  /* ════════════════════════════════════════════════════════════════════════
   * 6. LAYOUT: find bars, assign edges, take them out of the flow
   * ════════════════════════════════════════════════════════════════════════ */

  function refreshBrowserEl() {
    if (browserEl && browserEl.isConnected) return true;
    browserEl = document.getElementById('browser');
    if (!browserEl) return false;
    if (browserClassObserver) {
      browserClassObserver.disconnect();
      browserClassObserver.observe(browserEl, { attributes: true, attributeFilter: ['class'] });
    }
    return true;
  }

  function layoutSignature() {
    return browserEl ? [...browserEl.classList].filter(c => !VOLATILE_BROWSER_CLASSES.has(c)).sort().join(' ') : '';
  }

  /** Which edge does a toolbar belong to? Horizontal bars → top/bottom, vertical → left/right. */
  function classify(r, vw, vh) {
    if (r.width >= r.height) return (r.top + r.height / 2) < vh / 2 ? 'top' : 'bottom';
    return (r.left + r.width / 2) < vw / 2 ? 'left' : 'right';
  }

  /**
   * Where a bar sits while it is an overlay ("target rect", viewport px):
   *  - its natural spot, moved `gap` px away from the window edges (floating tile),
   *  - side bars span the full height when the top/bottom bars are auto-hidden too –
   *    like Vivaldi, only one edge is ever open at a time, so they never collide.
   */
  function targetRect(edge, r, vw, vh, hidden) {
    const g = lookOf(edge).gap;
    let { left, top, right, bottom } = r;
    if (edge === 'top' || edge === 'bottom') {
      if (left <= 1) left = g;
      if (right >= vw - 1) right = vw - g;
      const dy = edge === 'top' ? g : -g;
      top += dy; bottom += dy;
    } else {
      if (hidden.top || top <= 1) top = g;
      if (hidden.bottom || bottom >= vh - 1) bottom = vh - g;
      const dx = edge === 'left' ? g : -g;
      left += dx; right += dx;
    }
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  /** Distance of a target rect from its window edge (used to slide it fully off-screen). */
  function edgeOffset(edge, T, vw, vh) {
    return { top: T.top, bottom: vh - T.bottom, left: T.left, right: vw - T.right }[edge];
  }

  /**
   * First attempt: pin with insets, so the bar keeps stretching along its edge and
   * its own size (e.g. a resizable tab bar) can still change.
   */
  function insetGeometry(edge, T, vw, vh) {
    const g = { offset: edgeOffset(edge, T, vw, vh) };
    if (edge === 'top' || edge === 'bottom') {
      Object.assign(g, { left: T.left, right: vw - T.right, width: 'auto' });
      if (edge === 'top') Object.assign(g, { top: T.top, bottom: 'auto' });
      else Object.assign(g, { bottom: vh - T.bottom, top: 'auto' });
    } else {
      Object.assign(g, { top: T.top, bottom: vh - T.bottom, height: 'auto' });
      if (edge === 'left') Object.assign(g, { left: T.left, right: 'auto' });
      else Object.assign(g, { right: vw - T.right, left: 'auto' });
    }
    return g;
  }

  /** Fallback when insets did not produce the target rect: fixed position and size. */
  function explicitGeometry(T, offset) {
    return { top: T.top, left: T.left, right: 'auto', bottom: 'auto', width: T.width, height: T.height, offset };
  }

  const px = v => `${Math.round(v * 100) / 100}px`;

  /**
   * Corner radii of an edge's tile [top-left, top-right, bottom-right, bottom-left].
   * A corner is never rounder than its distance from the window edges, so a tile
   * with gap 0 is really flush with the edge it comes from (and only its inner
   * corners are round).
   */
  function tileRadii(U, vw, vh, R) {
    const cap = (a, b) => Math.max(0, Math.min(R, Math.max(a, b)));
    const dt = U.top, dl = U.left, dr = vw - U.right, db = vh - U.bottom;
    return [cap(dt, dl), cap(dt, dr), cap(db, dr), cap(db, dl)];
  }

  /**
   * The bars of one edge form ONE tile: each bar only gets the tile corners it
   * owns (first bar = closest to the window edge) and inner borders between
   * stacked bars are hidden.
   */
  function cornerStyle(edge, idx, count, radii) {
    const first = idx === 0;
    const last = idx === count - 1;
    const c = [0, 0, 0, 0];
    const own = (...ix) => { for (const i of ix) c[i] = radii[i]; };
    if (count === 1) own(0, 1, 2, 3);
    else if (edge === 'top')    { if (first) own(0, 1); if (last) own(2, 3); }
    else if (edge === 'bottom') { if (first) own(2, 3); if (last) own(0, 1); }
    else if (edge === 'left')   { if (first) own(0, 3); if (last) own(1, 2); }
    else if (edge === 'right')  { if (first) own(1, 2); if (last) own(0, 3); }
    const decl = [`border-radius:${c.map(px).join(' ')} !important`];
    const innerSide = { top: ['top', 'bottom'], bottom: ['bottom', 'top'], left: ['left', 'right'], right: ['right', 'left'] }[edge];
    if (!first) decl.push(`border-${innerSide[0]}-color:transparent !important`);
    if (!last) decl.push(`border-${innerSide[1]}-color:transparent !important`);
    return { decl, corners: c };
  }

  /** A solid inner part (panel) gets the tile corners it touches – otherwise it pokes out square. */
  function innerCorners(it) {
    if (!it.inner) return null;
    const r = it.r, cr = it.inner.r;
    const near = (a, b) => Math.abs(a - b) <= 1.5;
    const T = near(cr.top, r.top), B = near(cr.bottom, r.bottom), Lf = near(cr.left, r.left), Rt = near(cr.right, r.right);
    const k = it.cornerValues;
    return [T && Lf ? k[0] : 0, T && Rt ? k[1] : 0, B && Rt ? k[2] : 0, B && Lf ? k[3] : 0];
  }

  function ruleFor(it, look, slide) {
    const g = it.geom;
    const decl = [];
    for (const k of ['top', 'right', 'bottom', 'left', 'width', 'height']) {
      if (k in g) decl.push(`${k}:${g[k] === 'auto' ? 'auto' : px(g[k])} !important`);
    }
    decl.push(`--sah-slide:${px(slide)}`, `--sah-anim:${look.animationMs}ms`);
    decl.push(...it.cornerDecl, `z-index:${it.z} !important`);
    const rules = [`html[data-sah-active] [data-sah-id="${it.sid}"]{${decl.join(';')}}`];
    const ic = innerCorners(it);
    if (ic) rules.push(`html[data-sah-active] [data-sah-inner="${it.sid}"]{border-radius:${ic.map(px).join(' ')} !important}`);
    return rules.join('\n');
  }

  function tileRule(z, look) {
    const U = z.tileGeom;
    // !important everywhere: the tile lives inside Vivaldi's DOM and must not pick up Vivaldi's styles.
    const decl = [`top:${px(U.top)} !important`, `left:${px(U.left)} !important`, `width:${px(U.width)} !important`,
      `height:${px(U.height)} !important`, `--sah-slide:${px(z.slide)}`, `--sah-anim:${look.animationMs}ms`,
      `border-radius:${z.radii.map(px).join(' ')} !important`];
    // Frosted glass – only when translucent (backdrop-filter has a small GPU cost).
    decl.push(!z.solid && look.blur > 0 && look.opacity < 100
      ? `backdrop-filter:blur(${look.blur}px) saturate(1.4) !important` : 'backdrop-filter:none !important');
    return `html[data-sah-active] .sah-tile[data-sah-tile="${z.edge}"]{${decl.join(';')}}`;
  }

  /*
   * Vivaldi leaves a few px between the web page and the panel strip (and
   * sometimes other bars). With those bars floating as overlays the margin
   * shows up as a dark strip at the window edge. On auto-hidden edges we let
   * the page reach the window edge (only while the mod is active).
   */
  const flushed = new Map();   // element → Map(CSS property → edge). Kept between scans, so the page doesn't jump.
  let pageInsets = null;

  function flushRules() {
    const css = [];
    let n = 0;
    for (const [el, props] of flushed) {
      if (!el.isConnected) { flushed.delete(el); continue; }
      const id = String(++n);
      if (el.getAttribute('data-sah-flush') !== id) el.setAttribute('data-sah-flush', id);
      const decl = [...props].filter(([, edge]) => canUse(zones[edge])).map(([prop]) => `${prop}:0 !important`);
      if (decl.length) css.push(`html[data-sah-active] [data-sah-flush="${id}"]{${decl.join(';')}}`);
    }
    return css;
  }

  function clearFlush() {
    for (const el of flushed.keys()) el.removeAttribute('data-sah-flush');
    flushed.clear();
  }

  function flushPage(vw, vh) {
    const views = [...document.querySelectorAll('#webview-container webview')]
      .map(el => ({ el, r: el.getBoundingClientRect() }))
      .filter(v => v.r.width > 0 && v.r.height > 0)
      .sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height);
    if (!views.length) { pageInsets = null; return; }
    const { el: wv, r } = views[0];
    const gaps = { top: r.top, left: r.left, right: vw - r.right, bottom: vh - r.bottom };
    pageInsets = Object.fromEntries(EDGES.map(e => [e, Math.round(gaps[e] * 10) / 10]));
    const sides = EDGES.filter(e => canUse(zones[e]) && gaps[e] > 0.5 && gaps[e] <= 24);
    if (!sides.length) return;
    const container = document.getElementById('webview-container');
    let found = false;
    for (let node = wv; node && node.nodeType === 1; node = node.parentElement) {
      const cs = getComputedStyle(node);
      for (const side of sides) {
        for (const prop of [`margin-${side}`, `padding-${side}`, `border-${side}-width`]) {
          if (!(parseFloat(cs.getPropertyValue(prop)) > 0)) continue;
          if (!flushed.has(node)) flushed.set(node, new Map());
          flushed.get(node).set(prop, side);
          found = true;
        }
      }
      if (node === container || !container) break;
    }
    if (found) {
      writeRules();
      const after = wv.getBoundingClientRect();
      pageInsets = { top: after.top, left: after.left, right: vw - after.right, bottom: vh - after.bottom };
      log('page made flush with the window edge on', sides.join(', '));
    }
  }

  /*
   * A web page runs in its own process and is told about EVERY size its <webview> gets, even
   * one that only exists while a scan measures and never reaches the screen. (Seen in 8.3: the
   * page shrank and grew back within 20 ms – it "flapped".) So the pages keep their size while
   * we measure. Out of the flow, they can't influence the bars we are measuring either.
   */
  let holdStyle = null;

  function holdPages() {
    const css = [];
    for (const el of document.querySelectorAll('webview')) {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const id = String(css.length + 1);
      el.setAttribute('data-sah-hold', id);
      css.push(`[data-sah-hold="${id}"]{position:absolute !important;box-sizing:border-box !important;` +
        `width:${r.width}px !important;height:${r.height}px !important;` +
        'min-width:0 !important;min-height:0 !important;max-width:none !important;max-height:none !important}');
    }
    if (!holdStyle) { holdStyle = h('style', { id: 'sah-hold' }); document.head.appendChild(holdStyle); }
    holdStyle.textContent = css.join('\n');
  }

  function releasePages() {
    for (const el of document.querySelectorAll('[data-sah-hold]')) el.removeAttribute('data-sah-hold');
    if (holdStyle) holdStyle.textContent = '';
  }

  function writeRules() {
    const css = flushRules();
    for (const z of ZONES) {
      const look = lookOf(z.edge);
      for (const it of z.items) if (it.sid) css.push(ruleFor(it, look, z.slide));
      if (z.tileGeom) css.push(tileRule(z, look));
    }
    dynStyle.textContent = css.join('\n');
  }

  /* ── The tile: ONE background element per edge behind its bars ─────────
   * Painting each bar separately leaves a visible seam where two blurred
   * backgrounds meet. The tile sits right before the edge's first bar (same
   * stacking context, one z-index below), so it is always directly behind them.
   */
  function syncTiles() {
    for (const z of ZONES) {
      const first = z.items.find(it => it.sid);
      if (!first) {
        if (z.tile) { z.tile.remove(); z.tile = null; }
        z.tileGeom = null;
        continue;
      }
      if (!z.tile) z.tile = h('div', { class: 'sah-tile', 'data-sah-tile': z.edge, 'aria-hidden': 'true' });
      if (z.tile.parentElement !== first.el.parentElement) first.el.before(z.tile);
    }
  }

  function rectsDiffer(a, b) {
    return Math.abs(a.left - b.left) > 1 || Math.abs(a.top - b.top) > 1 ||
      Math.abs(a.width - b.width) > 1 || Math.abs(a.height - b.height) > 1;
  }

  /**
   * Measures Vivaldi's natural layout and (re)builds our overlay geometry.
   * All measuring happens synchronously in one task, so the UI doesn't flicker – and the
   * web pages keep their size meanwhile (holdPages).
   */
  function scan(why) {
    clearTimeout(scanTimer);
    scanTimer = 0;
    if (!refreshBrowserEl() || !dynStyle) return;
    holdPages();
    try { measureLayout(why); } finally { releasePages(); }
  }

  function measureLayout(why) {
    scanTimes.push(Date.now());
    lastLayoutSig = layoutSignature();
    const wasActive = state.active;
    computeActive();
    if (wasActive !== state.active) {
      HTML.toggleAttribute('data-sah-debug', !!settings.debug && state.active);
      for (const z of ZONES) if (z.state !== 'idle' && !state.active) closeZone(z, true, 'mod inactive');
    }

    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // 1) Natural layout: switch our overlay off (no transitions) and measure.
    HTML.setAttribute('data-sah-notransition', '');
    HTML.removeAttribute('data-sah-active');

    const found = [];
    const allCandidates = [];          // also the invisible ones – we watch them for size changes
    const seen = [];
    for (const bar of BARS) {
      for (const el of document.querySelectorAll(bar.sel)) {
        if (el.closest('.sah-settings, .sah-backdrop')) continue;
        const r = el.getBoundingClientRect();
        allCandidates.push(el);
        const visible = r.width >= 2 && r.height >= 2;
        seen.push({ sel: bar.sel, rect: [r.left, r.top, r.width, r.height].map(Math.round).join(','), visible });
        if (visible) found.push({ el, bar, r });
      }
    }
    const items = found.filter(f => !found.some(o => o !== f && o.el.contains(f.el)));
    lastCandidates = seen.map(c => {
      const it = items.find(i => i.bar.sel === c.sel);
      return { ...c, edge: it ? classify(it.r, vw, vh) : (c.visible ? 'nested' : 'too small') };
    });

    for (const z of ZONES) { z.items = []; z.els = []; }
    for (const it of items) {
      const z = zones[classify(it.r, vw, vh)];
      z.items.push(it);
      z.els.push(it.el);
    }

    // Order the bars of each edge from the window edge inwards (for the tile corners).
    const distance = (edge, r) => ({ top: r.top, bottom: vh - r.bottom, left: r.left, right: vw - r.right }[edge]);
    for (const z of ZONES) z.items.sort((a, b) => distance(z.edge, a.r) - distance(z.edge, b.r));
    for (const it of items) captureNaturalColors(it);   // our overrides are off right now
    readVivaldiAutoHideLook();

    // 2) Tag bars of usable edges and write their geometry rules.
    const hidden = { top: canUse(zones.top), bottom: canUse(zones.bottom) };
    const tagged = new Set();
    let n = 0;
    const taggedInner = new Set();
    for (const z of ZONES) {
      z.tileGeom = null;
      z.solid = false;
      if (!canUse(z)) continue;
      for (const it of z.items) {
        it.sid = String(++n);
        it.T = targetRect(z.edge, it.r, vw, vh, hidden);
        it.geom = insetGeometry(z.edge, it.T, vw, vh);
      }
      // The tile = union of the bars' target rects.
      const U = z.items.reduce((u, it) => ({
        left: Math.min(u.left, it.T.left), top: Math.min(u.top, it.T.top),
        right: Math.max(u.right, it.T.right), bottom: Math.max(u.bottom, it.T.bottom),
      }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
      if (z.edge === 'top') U.bottom += TILE_INNER_PAD.top;
      if (z.edge === 'bottom') U.top -= TILE_INNER_PAD.bottom;
      U.width = U.right - U.left;
      U.height = U.bottom - U.top;
      U.offset = edgeOffset(z.edge, U, vw, vh);
      z.tileGeom = U;
      // Bars and tile of an edge slide the SAME distance (tile size + gap), so they
      // move as one rigid block – otherwise they drift apart during the animation.
      z.slide = U.offset + (z.edge === 'top' || z.edge === 'bottom' ? U.height : U.width) + 4;
      z.radii = tileRadii(U, vw, vh, lookOf(z.edge).radius);
      z.solid = z.items.some(it => it.inner);
      z.items.forEach((it, idx) => {
        const cs = cornerStyle(z.edge, idx, z.items.length, z.radii);
        it.cornerDecl = cs.decl;
        it.cornerValues = cs.corners;
        // Popups open INWARD (address-bar suggestions reach down over the bookmarks bar),
        // so the bar closest to the window edge must be painted on top of the ones further in.
        it.z = 2147482000 + (z.items.length - 1 - idx);
        it.el.setAttribute('data-sah-zone', z.edge);
        it.el.setAttribute('data-sah-id', it.sid);
        tagged.add(it.el);
        if (it.inner) { it.inner.el.setAttribute('data-sah-inner', it.sid); taggedInner.add(it.inner.el); }
        for (const el of it.clear) { el.setAttribute('data-sah-clear', ''); taggedInner.add(el); }
      });
    }
    for (const el of document.querySelectorAll('[data-sah-inner], [data-sah-clear]')) {
      if (!taggedInner.has(el)) { el.removeAttribute('data-sah-inner'); el.removeAttribute('data-sah-clear'); }
    }
    syncTiles();
    for (const el of document.querySelectorAll('[data-sah-zone]')) {
      if (!tagged.has(el)) { el.removeAttribute('data-sah-zone'); el.removeAttribute('data-sah-id'); }
    }
    writeRules();

    // 3) Activate and verify that every bar sits exactly at its target rect.
    if (tagged.size) {
      HTML.setAttribute('data-sah-active', '');
      HTML.setAttribute('data-sah-measuring', ''); // transform: none while measuring
      const taggedItems = items.filter(it => it.sid);
      const wrong = taggedItems.filter(it => rectsDiffer(it.el.getBoundingClientRect(), it.T));
      if (wrong.length) {
        for (const it of wrong) it.geom = explicitGeometry(it.T, it.geom.offset);
        writeRules();
        // A positioned ancestor can shift "fixed" elements → correct by the measured delta.
        let again = false;
        for (const it of wrong) {
          const a = it.el.getBoundingClientRect();
          const dx = a.left - it.T.left;
          const dy = a.top - it.T.top;
          if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) { it.geom.left -= dx; it.geom.top -= dy; again = true; }
        }
        if (again) writeRules();
        log('explicit geometry used for', wrong.map(it => it.bar.sel).join(', '));
      }
      // Same check for the tiles (a positioned parent would shift them too).
      let tileFix = false;
      for (const z of ZONES) {
        if (!z.tile || !z.tileGeom) continue;
        const a = z.tile.getBoundingClientRect();
        const dx = a.left - z.tileGeom.left;
        const dy = a.top - z.tileGeom.top;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          z.tileGeom = { ...z.tileGeom, left: z.tileGeom.left - dx, top: z.tileGeom.top - dy };
          tileFix = true;
        }
      }
      if (tileFix) writeRules();
      releasePages();   // the new layout is complete: now they get their final size, once
      flushPage(vw, vh);
      HTML.removeAttribute('data-sah-measuring');
    } else {
      clearFlush();
      writeRules();
    }

    void HTML.offsetWidth; // flush styles while transitions are still disabled
    requestAnimationFrame(() => requestAnimationFrame(() => HTML.removeAttribute('data-sah-notransition')));

    for (const z of ZONES) updateTile(z);
    syncStrips();
    observeBars(allCandidates);
    refreshUIs();
    log('scan', why || '', Object.fromEntries(EDGES.map(e => [e, zones[e].items.map(i => i.bar.sel).join(' + ') || '–'])));
  }

  function queueScan(why) {
    const now = Date.now();
    scanTimes = scanTimes.filter(ts => now - ts < 3000);
    const throttled = scanTimes.length > 20;
    if (throttled && scanTimes.length === 21) {
      console.warn('[BetterAutoHide] Many layout rescans – throttling. Please report this (see tools/diagnose.js).');
    }
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => scan(why), throttled ? 2000 : TIMING.SCAN_DEBOUNCE_MS);
  }

  /** Vivaldi sometimes renders a bar first and sizes it a moment later → look again. */
  function followUpScans(why) {
    for (const ms of TIMING.FOLLOW_UP_SCANS_MS) setTimeout(() => scan(`${why} +${ms}ms`), ms);
  }

  /* Rescan when a bar changes size (bookmarks bar toggled, tab bar resized …). */
  const roSizes = new WeakMap();
  let observedBars = new Set();
  const startedAt = Date.now();
  const resizeObserver = new ResizeObserver(entries => {
    let changed = false;
    for (const en of entries) {
      const { width, height } = en.contentRect;
      const prev = roSizes.get(en.target);
      roSizes.set(en.target, { width, height });
      if (prev && (Math.abs(prev.width - width) > 1 || Math.abs(prev.height - height) > 1)) changed = true;
      if (prev) maybeAnnouncePanel(en.target, width - prev.width);
      if (en.target.matches(FLOATING_PANEL)) queueOverhang();
    }
    if (changed) queueScan('bar size changed');
  });

  /**
   * A side bar got much wider while its edge is hidden = Vivaldi opened a panel by itself
   * (a download started, Ctrl+J, a panel shortcut …). Show the edge for a few seconds so
   * you see it, like a notification; moving the mouse onto it switches to normal behaviour.
   */
  function maybeAnnouncePanel(el, grewBy) {
    if (grewBy < 40) return;
    const zone = ZONES.find(z => (z.edge === 'left' || z.edge === 'right') && z.els.some(b => b === el || b.contains(el)));
    if (!zone || zone.state !== 'idle' || !canUse(zone)) return;
    openZone(zone, 'a panel opened');
    hold(zone, 'notify', TIMING.PANEL_NOTIFY_MS);
  }

  /*
   * A panel floating over the page (Vivaldi's "Floating Panel" option) sticks out of its bar:
   * the bar is only as wide as its icons. To hide it too, the edge slides out further by
   * exactly that part. It stays open for Vivaldi and comes back with the bar, like a docked
   * panel; Vivaldi's own "Auto-Close Inactive Panel" still closes it on a click elsewhere.
   */
  const FLOATING_PANEL = '.panel-group';
  let overhangTimer = 0;

  function overhangOf(zone) {
    let out = 0;
    if (zone.edge !== 'left' && zone.edge !== 'right') return out;
    for (const bar of zone.els) {
      const b = bar.getBoundingClientRect();     // bar and panel move together, so only their difference counts
      for (const panel of bar.querySelectorAll(FLOATING_PANEL)) {
        const p = panel.getBoundingClientRect();
        if (p.width >= 1 && p.height >= 1) out = Math.max(out, zone.edge === 'right' ? b.left - p.left : p.right - b.right);
      }
    }
    return Math.ceil(out);
  }

  function updateOverhang(zone) {
    const out = overhangOf(zone);
    if (out === (zone.overhang || 0)) return;
    zone.overhang = out;
    HTML.style.setProperty(`--sah-overhang-${zone.edge}`, `${out}px`);
  }

  /** The panel changed while its bar is hidden → adjust once Vivaldi's own panel animation is over. */
  function queueOverhang() {
    clearTimeout(overhangTimer);
    overhangTimer = setTimeout(() => { for (const z of ZONES) if (z.state === 'idle' || z.state === 'armed') updateOverhang(z); }, TIMING.PANEL_SETTLE_MS);
  }

  /** Vivaldi creates the panel element when a panel is first opened → watch it from then on. */
  function watchNewPanel(node) {
    if (Date.now() - startedAt < TIMING.PANEL_STARTUP_MS) return;   // a panel left open last time: scans find it
    for (const el of node.matches(FLOATING_PANEL) ? [node] : node.querySelectorAll(FLOATING_PANEL)) {
      if (roSizes.has(el) || !ZONES.some(z => z.els.some(b => b.contains(el)))) continue;
      roSizes.set(el, { width: 0, height: 0 });
      resizeObserver.observe(el);
    }
  }

  function observeBars(elements) {
    const next = new Set(elements);
    for (const el of observedBars) if (!next.has(el)) resizeObserver.unobserve(el);
    for (const el of next) {
      if (observedBars.has(el)) continue;
      // ResizeObserver sends no first notification for 0×0 elements – remember them as 0×0 so
      // that growing later (Vivaldi sizing a bar after rendering it) counts as a change.
      const r = el.getBoundingClientRect();
      if (!roSizes.has(el) && (r.width < 2 || r.height < 2)) roSizes.set(el, { width: 0, height: 0 });
      resizeObserver.observe(el);
    }
    // A panel floating over the page (Vivaldi's "panel as overlay") opens without making the
    // panel container wider – watch the panel itself too.
    for (const el of next) {
      for (const inner of el.querySelectorAll ? el.querySelectorAll(FLOATING_PANEL) : []) {
        if (observedBars.has(inner)) continue;
        const r = inner.getBoundingClientRect();
        if (!roSizes.has(inner)) roSizes.set(inner, { width: r.width < 2 ? 0 : r.width, height: r.height });
        resizeObserver.observe(inner);
        observedBars.add(inner);
      }
    }
    observedBars = next;
  }

  /* ════════════════════════════════════════════════════════════════════════
   * 7. TRIGGER STRIPS (the invisible hover zones at the window edges)
   * ════════════════════════════════════════════════════════════════════════ */

  function createStrip(zone) {
    const s = h('div', { class: 'sah-strip', 'data-edge': zone.edge, 'aria-hidden': 'true' });
    const clickThrough = () => settings.zones[zone.edge].clickThrough;
    // Click-through edges ignore the mouse while a button is held (dragging a scrollbar thumb, selecting text).
    const ignore = e => clickThrough() && e.buttons;
    s.addEventListener('pointerenter', e => { if (!zone.requireMove && !ignore(e)) arm(zone, e); });
    s.addEventListener('pointermove', e => {
      if (zone.requireMove) {
        if (!e.movementX && !e.movementY) return;   // synthetic move after a layout change
        zone.requireMove = false;
      }
      if (ignore(e)) return;
      if (ignoring(zone, e)) { if (zone.state === 'armed') { disarm(zone); log(zone.edge, 'ignore key held'); } return; }
      if (zone.state === 'idle') arm(zone, e);
      else if (zone.state === 'armed' && modifierHeld(e)) openZone(zone, 'modifier');
    });
    s.addEventListener('pointerleave', e => {
      // Leaving the document over the window border is handled centrally (onEdgeExit):
      // at the top of a maximized window that means "pressed against the edge", not "gone".
      if (!e.relatedTarget) return;
      disarm(zone);
    });
    s.addEventListener('pointerdown', e => {
      if (clickThrough()) { e.preventDefault(); stepAside(zone, `button ${e.button}`); return; }
      if (e.button === 0 && settings.clickEdgeOpensNow && !ignoring(zone, e)) { e.preventDefault(); openZone(zone, 'edge click'); }
    });
    // A page scrollbar under the strip: the wheel is meant for the page.
    s.addEventListener('wheel', () => { if (clickThrough()) stepAside(zone, 'wheel'); }, { passive: true });
    s.addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      if (clickThrough()) stepAside(zone, 'right-click');   // the right-click belongs to the page
      else openDialog();
    });
    return s;
  }

  /*
   * Click-through: an element either catches the mouse or lets it through –
   * "catch hover, pass clicks" does not exist, and a click can't be forwarded
   * into the page (it runs in another process). So a click/wheel step on the
   * strip makes it step aside (pointer-events: none) for a few seconds; the
   * page underneath (typically its scrollbar) then gets the following input.
   */
  function stepAside(zone, why) {
    if (!zone.strip) return;
    disarm(zone);
    zone.strip.classList.add('sah-passthrough');
    clearTimeout(zone.passTimer);
    zone.passTimer = setTimeout(() => restoreStrip(zone, true), TIMING.PASS_THROUGH_MS);
    log(zone.edge, 'trigger zone steps aside (click-through)', why);
  }

  /** `stillThere`: the mouse may still rest on the spot → it has to really move before the strip reacts. */
  function restoreStrip(zone, stillThere) {
    clearTimeout(zone.passTimer);
    zone.passTimer = 0;
    if (!zone.strip || !zone.strip.classList.contains('sah-passthrough')) return;
    zone.strip.classList.remove('sah-passthrough');
    if (stillThere) zone.requireMove = true;
    log(zone.edge, 'trigger zone back');
  }

  function syncStrips() {
    for (const z of ZONES) {
      const want = canUse(z);
      if (want && !z.strip) {
        z.strip = createStrip(z);
        document.body.appendChild(z.strip);
      } else if (!want && z.strip) {
        clearTimeout(z.passTimer);
        z.passTimer = 0;
        z.strip.remove();
        z.strip = null;
        if (z.state !== 'idle') closeZone(z, true, 'edge unavailable');
      }
    }
    layoutStrips();
    syncMacButtons();
  }

  /*
   * Overlapping trigger zones.
   * 1) Where two closed edges' strips overlap (a corner), only the one on top
   *    reacts: the edge with the shorter "Show after" – or the user's own order.
   * 2) An open toolbar is never covered by another edge's strip: those strips
   *    are shortened by the space the open tile takes. Otherwise moving onto
   *    the open tile's end armed the other edge, which then closed this one,
   *    whose strip came back and covered the other tile … (flip-flopping).
   */
  function zoneOrder() {
    if (settings.customPriority) return settings.priority.slice();
    const base = settings.priority;
    return EDGES.slice().sort((a, b) =>
      (settings.zones[a].openDelay - settings.zones[b].openDelay) || (base.indexOf(a) - base.indexOf(b)));
  }

  /** Rank 0 = wins. */
  function zoneRank(edge) { return zoneOrder().indexOf(edge); }

  function setStyle(el, prop, value) { if (el.style[prop] !== value) el.style[prop] = value; }

  function layoutStrips() {
    const order = zoneOrder();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const openTiles = ZONES.filter(o => (o.state === 'open' || o.state === 'closing') && o.tileGeom);
    for (const z of ZONES) {
      if (!z.strip) continue;
      setStyle(z.strip, 'zIndex', String(2147483000 + EDGES.length - order.indexOf(z.edge)));
      const vertical = z.edge === 'left' || z.edge === 'right';
      let start = 0;   // cut off at the top (vertical strip) / left (horizontal strip)
      let end = 0;     // cut off at the bottom / right
      if (z.state === 'idle' || z.state === 'armed') {
        const size = settings.zones[z.edge].triggerSize;
        const across = { top: [0, size], bottom: [vh - size, vh], left: [0, size], right: [vw - size, vw] }[z.edge];
        const len = vertical ? vh : vw;
        for (const o of openTiles) {
          if (o === z) continue;
          const g = o.tileGeom;
          const [a0, a1] = vertical ? [g.left, g.right] : [g.top, g.bottom];   // tile across the strip
          if (a1 <= across[0] || a0 >= across[1]) continue;                    // doesn't reach into the strip
          const [b0, b1] = vertical ? [g.top, g.bottom] : [g.left, g.right];   // tile along the strip
          if ((b0 + b1) / 2 < len / 2) start = Math.max(start, Math.ceil(b1));
          else end = Math.max(end, Math.ceil(len - b0));
        }
        if (start + end >= len) { start = 0; end = len; }
      }
      setStyle(z.strip, vertical ? 'top' : 'left', start ? `${start}px` : '');
      setStyle(z.strip, vertical ? 'bottom' : 'right', end ? `${end}px` : '');
      z.strip.classList.toggle('sah-clipped', !!(start || end));
    }
    updateIgnore('layout');
  }

  /*
   * macOS window buttons ("traffic lights"). Since Vivaldi 6.7 they are native
   * buttons, out of reach for CSS. Vivaldi places them through
   * vivaldi.windowPrivate.setControlButtonsPosition(windowId, position), which
   * also knows 'hidden'. We wrap that function: Vivaldi's own calls are
   * remembered (to restore exactly its position) and, while the top edge is
   * hidden, turned into 'hidden'. Everywhere else the wrapper is a no-op.
   */
  const macButtons = { orig: null, wanted: null, applied: null, hidden: false, calls: [], reasserts: 0 };

  function windowId() {
    return typeof window.vivaldiWindowId === 'number' ? window.vivaldiWindowId : null;
  }

  /**
   * Where the buttons go while visible. Vivaldi picks its preset for its normal
   * layout; our floating top tile sits lower, so the user can choose another one.
   */
  function visibleMacPosition() {
    const own = macButtons.wanted || 'native';
    // Vivaldi hid them itself (e.g. in full screen) → respect that.
    if (own === 'hidden' || PLATFORM !== 'mac' || !state.active || !canUse(zones.top)) return own;
    return settings.macButtonsPosition === 'auto' ? autoHideMacPosition() : settings.macButtonsPosition;
  }

  /*
   * Our floating top tile is modelled on Vivaldi's own auto-hide, and with that
   * switched on the buttons line up. So "automatic" = the preset Vivaldi uses for
   * its own auto-hide: learned whenever Vivaldi positions them while its
   * auto-hide is on (remembered), until then its 'autohideHeavyPadding' preset.
   */
  const OAH_BUTTONS_KEY = 'smartAutoHide.macButtonsAutoHide.v1';
  function autoHideMacPosition() {
    try {
      const v = localStorage.getItem(OAH_BUTTONS_KEY);
      if (MAC_POSITIONS.includes(v) && v !== 'auto') return v;
    } catch (_) { /* ignore */ }
    return 'autohideHeavyPadding';
  }

  function wrapMacButtons() {
    if (macButtons.orig) return true;
    let wp = null;
    try { wp = window.vivaldi && window.vivaldi.windowPrivate; } catch (_) { /* no API */ }
    if (!wp || typeof wp.setControlButtonsPosition !== 'function') return false;
    const orig = wp.setControlButtonsPosition;
    macButtons.orig = (...args) => orig.apply(wp, args);
    try {
      wp.setControlButtonsPosition = function (id, position, ...rest) {
        if (id == null || windowId() === null || String(id) === String(windowId())) {
          const asked = position;
          macButtons.wanted = position;
          if (position !== 'hidden' && MAC_POSITIONS.includes(position) && detectNativeAutoHide()) {
            try { localStorage.setItem(OAH_BUTTONS_KEY, position); } catch (_) { /* ignore */ }   // Vivaldi's own auto-hide is on: learn
          }
          if (position !== 'hidden') position = macButtons.hidden ? 'hidden' : visibleMacPosition();
          macButtons.applied = position;
          macButtons.calls.push(`${new Date().toISOString().slice(11, 23)} ${asked}\u2192${position}`);
          if (macButtons.calls.length > 10) macButtons.calls.shift();
          if (settings) log('top', 'Vivaldi positions the window buttons', asked, position !== asked ? `\u2192 ${position}` : '');
        }
        return orig.call(this, id, position, ...rest);
      };
    } catch (_) {
      // read-only API object: we can still hide/show, but Vivaldi may re-show them on layout changes
    }
    return true;
  }

  let macButtonsTimer = 0;

  function syncMacButtons() {
    clearTimeout(macButtonsTimer);
    macButtonsTimer = 0;
    const hide = PLATFORM === 'mac' && settings.hideMacButtons && state.active && canUse(zones.top)
      && (zones.top.state === 'idle' || zones.top.state === 'armed');
    const position = hide ? 'hidden' : visibleMacPosition();
    // Never touched yet and nothing to change (e.g. Windows) → leave Vivaldi alone.
    if (macButtons.applied === null ? position === (macButtons.wanted || 'native') : position === macButtons.applied) return;
    // Native buttons can't slide. While the top bar is still sliding in, they would float over
    // the page → show them the moment the bar has arrived. (Hiding stays immediate.)
    if (!hide && macButtons.hidden && zones.top.state !== 'idle') {
      const left = lookOf('top').animationMs - (Date.now() - zones.top.openedAt);
      if (left > 0) { macButtonsTimer = setTimeout(syncMacButtons, left); return; }
    }
    if (!wrapMacButtons() || windowId() === null) return;
    macButtons.hidden = hide;
    macButtons.applied = position;
    try {
      const r = macButtons.orig(windowId(), position);
      if (r && typeof r.catch === 'function') r.catch(() => {});
      log('top', 'macOS window buttons', position);
    } catch (err) {
      log('top', 'macOS window buttons: Vivaldi refused', String(err && err.message || err));
    }
  }

  /*
   * Seen on macOS: after a click into a web page the buttons were back, although
   * Vivaldi's calls go through our wrapper. Whatever brings them back (macOS
   * re-laying out the title bar when the window/page takes focus, or a call that
   * bypasses the wrapper), we simply say "hidden" again: right after focus
   * changes, and every few seconds as a safety net. Repeating "hidden" is harmless.
   */
  function reassertMacButtons(why) {
    if (PLATFORM !== 'mac' || !macButtons.orig || macButtons.applied !== 'hidden' || windowId() === null) return;
    try {
      const r = macButtons.orig(windowId(), 'hidden');
      if (r && typeof r.catch === 'function') r.catch(() => {});
      macButtons.reasserts++;
      if (why !== 'periodic') log('top', 'window buttons: hidden again', why);
    } catch (_) { /* ignore */ }
  }

  function reassertMacButtonsSoon(why) {
    if (PLATFORM !== 'mac' || macButtons.applied !== 'hidden') return;
    reassertMacButtons(why);
    requestAnimationFrame(() => reassertMacButtons(why));
    for (const ms of [40, 120, 300, 800]) setTimeout(() => reassertMacButtons(why), ms);
  }

  /** Show the top toolbar for a few seconds (preview of the window-button position). */
  function previewTop() {
    const z = zones.top;
    if (!canUse(z)) return;
    openZone(z, 'preview');
    hold(z, 'notify', TIMING.PANEL_NOTIFY_MS);
  }

  /* ════════════════════════════════════════════════════════════════════════
   * 8. STATE MACHINE (per edge)
   * ════════════════════════════════════════════════════════════════════════ */

  function setOpenAttr(zone, open) {
    const attr = `data-sah-${zone.edge}`;
    if (!open) updateOverhang(zone);   // before it starts sliding out
    if (open) HTML.setAttribute(attr, 'open'); else HTML.removeAttribute(attr);
    zone.strip?.classList.toggle('sah-open', open); // debug colours: armed = yellow, open = green
    layoutStrips();
    syncMacButtons();
    queuePushOverlays();
  }

  function clearTimer(zone) {
    if (zone.timer) { clearTimeout(zone.timer); zone.timer = 0; }
  }

  /** Mouse entered the trigger strip → start the open delay. */
  function arm(zone, e) {
    if (!canUse(zone) || Date.now() < zone.suppressUntil) return;
    if (zone.state === 'open') return;
    if (ignoring(zone, e)) { if (zone.state === 'armed') disarm(zone); return; }
    if (zone.state === 'closing') { openZone(zone, 're-entered'); return; }
    // "Only while the key is held": without the key nothing happens (window-frame events carry no key info).
    if (settings.requireModifier && settings.instantModifier !== 'none' && !(e && modifierHeld(e))) return;
    if (e && modifierHeld(e)) { openZone(zone, 'modifier'); return; }
    if (zone.state === 'armed') return;
    const handoff = handoffDelay(zone);
    const delay = settings.zones[zone.edge].openDelay + handoff;
    if (delay <= 0) { openZone(zone, 'no delay'); return; }
    zone.state = 'armed';
    zone.strip?.classList.add('sah-armed');
    zone.timer = setTimeout(() => {
      zone.timer = 0;
      if (zone.state === 'armed') openZone(zone, `rested ${delay}ms`);
    }, delay);
    startWatchdog();
    log(zone.edge, 'armed', `${delay}ms`, handoff ? `(incl. ${handoff}ms hand-over from another edge)` : '');
  }

  /**
   * Moving from an open bar straight into another edge's trigger zone (e.g. off
   * the left end of the bottom bar) must not swap bars instantly: the other
   * edge waits "Hand-over delay" (handoffMs) longer than usual. Resting there
   * still opens the other edge.
   */
  function handoffDelay(zone) {
    const now = Date.now();
    let extra = 0;
    for (const o of ZONES) {
      if (o === zone) continue;
      if (o.state === 'open' || o.state === 'closing') {
        extra = Math.max(extra, settings.handoffMs);
      } else if (o.closedAt && now - o.closedAt < settings.handoffMs) {
        extra = Math.max(extra, settings.handoffMs - (now - o.closedAt));   // it closed just now
      }
    }
    return extra;
  }

  /** Mouse left the strip before the delay ran out → it was just passing by. */
  function disarm(zone) {
    if (zone.state !== 'armed') return;
    clearTimer(zone);
    zone.state = 'idle';
    zone.strip?.classList.remove('sah-armed');
    log(zone.edge, 'cancelled (just passing by)');
  }

  function openZone(zone, why) {
    if (!canUse(zone)) return;
    clearTimer(zone);
    zone.strip?.classList.remove('sah-armed');
    restoreStrip(zone, false);
    if (zone.state !== 'open') {
      zone.openedAt = Date.now();
      // While the bar is still sliding in it isn't under the mouse yet: keep the trigger strip
      // at full size until the animation is done, or "mouse left the strip" would close it again.
      const anim = lookOf(zone.edge).animationMs;
      if (zone.strip) {
        zone.strip.classList.add('sah-opening');
        clearTimeout(zone.openingTimer);
        zone.openingTimer = setTimeout(() => zone.strip && zone.strip.classList.remove('sah-opening'), anim + 50);
      }
      updateTile(zone); // the theme can change → refresh on every open
      log(zone.edge, 'open', why);
    }
    zone.state = 'open';
    setOpenAttr(zone, true);
    // Like Vivaldi: only one edge at a time (side bars use the full height and would overlap).
    {
      for (const o of ZONES) {
        if (o === zone || o.state === 'idle') continue;
        if (o.state === 'armed') disarm(o); else closeZone(o, true, `${zone.edge} opened`, true);
      }
    }
    startWatchdog();
  }

  /** Ask to close after `delay` ms. Guards (hover, typing, menus) can veto. */
  function requestClose(zone, delay, why) {
    if (zone.state === 'armed') { disarm(zone); return; }
    if (zone.state !== 'open' && zone.state !== 'closing') return;
    if (shouldStayOpen(zone)) {
      if (zone.state === 'closing') { clearTimer(zone); zone.state = 'open'; }
      return;
    }
    if (delay <= 0) { closeZone(zone, false, why); return; }
    if (zone.state === 'closing' && zone.timer) return; // already counting down
    zone.state = 'closing';
    zone.timer = setTimeout(() => { zone.timer = 0; closeZone(zone, false, why); }, delay);
  }

  /**
   * Close now. `force` skips the guards (used for Esc, blur, page click …) and
   * briefly ignores the edge afterwards – unless `noCooldown` (another edge opened).
   */
  function closeZone(zone, force, why, noCooldown = false) {
    if (!force && shouldStayOpen(zone)) {
      clearTimer(zone);
      if (zone.state === 'closing') zone.state = 'open';
      return;
    }
    clearTimer(zone);
    const wasOpen = zone.state === 'open' || zone.state === 'closing';
    if (wasOpen) { dismissDownloads(zone, why); closeDownloadsPopup(zone); }
    zone.state = 'idle';
    zone.holdUntil = 0;
    zone.holdReason = '';
    zone.strip?.classList.remove('sah-armed', 'sah-opening');
    clearTimeout(zone.openingTimer);
    setOpenAttr(zone, false);
    if (force && !noCooldown) zone.suppressUntil = Date.now() + TIMING.FORCED_CLOSE_COOLDOWN_MS;
    if (zone.staleSuspected) { zone.requireMove = true; zone.staleSuspected = false; }
    zone.lastStayReason = '';
    if (wasOpen) { zone.closedAt = Date.now(); log(zone.edge, 'closed', why); }
  }

  function closeAll(force, why) {
    for (const z of ZONES) {
      if (z.state === 'idle') continue;
      if (force) closeZone(z, true, why); else requestClose(z, 0, why);
    }
  }

  /** Re-check an open bar (e.g. after focus left it). */
  function evaluate(zone) {
    if (zone.state !== 'open' && zone.state !== 'closing') return;
    if (shouldStayOpen(zone)) {
      if (zone.state === 'closing') { clearTimer(zone); zone.state = 'open'; }
    } else {
      requestClose(zone, settings.zones[zone.edge].closeDelay, 'evaluate');
    }
  }

  /* ── Guards ──────────────────────────────────────────────────────────── */

  function isHovered(zone) {
    // While open, the strip covers the gap between window edge and floating tile → counts as the bar.
    if (zone.els.some(el => el.isConnected && el.matches(':hover')) || !!(zone.strip && zone.strip.matches(':hover'))) return true;
    const popup = downloadsPopupOf(zone);
    return !!popup && popup.matches(':hover');
  }

  /**
   * "Typing" = a text field inside the bar has focus AND a key was pressed
   * recently. Merely having focus in the address bar is NOT enough – that is
   * a classic reason for a bar getting stuck.
   * A focused web panel (a <webview> inside the panel bar) counts as typing.
   */
  function isTyping(zone) {
    if (!settings.keepOpenWhileTyping) return false;
    const a = document.activeElement;
    // Vivaldi puts the focus into the Downloads popup by itself, so there only a real key press counts.
    const popup = downloadsPopupOf(zone);
    if (popup && popup.contains(a)) return isTextEntry(a) && lastKeyAt > focusAt && Date.now() - lastKeyAt < TIMING.TYPING_IDLE_MS;
    if (!a || !zone.els.some(el => el.contains(a))) return false;
    if (a.tagName === 'WEBVIEW') return true;
    if (!isTextEntry(a)) return false;
    return Date.now() - Math.max(lastKeyAt, focusAt) < TIMING.TYPING_IDLE_MS;
  }

  /**
   * Why must this bar stay open? '' = it may close.
   * The anti-stuck timeout distrusts the browser's hover state when the mouse
   * has not moved for a long time: if the browser never told us that the mouse
   * left the bar (the classic "stuck" case), we would otherwise wait forever.
   */
  function stayReason(zone, ignoreHover = false) {
    const now = Date.now();
    if (zone.holdUntil > now) return `hold:${zone.holdReason}`;
    if (isTyping(zone)) return 'typing';
    if (!ignoreHover && isHovered(zone)) {
      const stale = settings.staleHoverMs > 0 && now - Math.max(lastUiPointerAt, zone.openedAt) > settings.staleHoverMs;
      if (!stale) return 'hover';
      zone.staleSuspected = true;
    }
    return '';
  }

  function shouldStayOpen(zone, ignoreHover = false) {
    return stayReason(zone, ignoreHover) !== '';
  }

  function hold(zone, reason, ms) {
    const now = Date.now();
    if (reason === 'notify' && zone.holdReason === 'notify' && zone.holdUntil > now + ms && !zone.notifyShorten) return;
    zone.notifyShorten = false;
    zone.holdUntil = now + ms;
    zone.holdReason = reason;
    zone.holdStart = now;
    startWatchdog();
  }

  function releaseHolds(reason) {
    for (const z of ZONES) if (z.holdUntil && z.holdReason === reason) releaseHold(z);
  }

  function releaseHold(zone) {
    zone.holdUntil = 0;
    zone.holdReason = '';
    evaluate(zone);
  }

  /* ── Watchdog: closes bars whose "mouse left" event got lost ────────── */

  function startWatchdog() {
    if (!watchdog) watchdog = setInterval(tick, TIMING.WATCHDOG_MS);
  }

  function tick() {
    const now = Date.now();
    let busy = false;
    for (const z of ZONES) {
      if (z.state === 'idle') continue;
      busy = true;
      const reason = stayReason(z);
      if (reason !== z.lastStayReason) {
        if (z.state !== 'armed') log(z.edge, 'stays open because:', reason || '(nothing \u2013 may close)', z.staleSuspected ? '[mouse idle \u2192 anti-stuck]' : '');
        z.lastStayReason = reason;
      }
      if (z.state === 'open' && now - z.openedAt > TIMING.OPEN_GRACE_MS + lookOf(z.edge).animationMs && !reason) {
        requestClose(z, settings.zones[z.edge].closeDelay, z.staleSuspected ? 'anti-stuck timeout' : 'watchdog');
      } else if (z.state === 'closing' && reason) {
        clearTimer(z);
        z.state = 'open';
      }
    }
    // Popups can be added anywhere in the document (not only where we observe mutations).
    if (shownZone()) pushOverlays();
    if (!busy) { clearInterval(watchdog); watchdog = 0; }
  }

  /* ── The pointer left the document at a window edge ─────────────────────
   *
   * The operating system treats the outermost pixel row of a window (and the resize border
   * of a non-maximized window) as window FRAME. Moving there looks exactly like
   * "the mouse left the window" to us. So we decide by edge:
   *
   *  - "wall": an edge the mouse cannot cross (top of a maximized window; all
   *    sides on a single monitor). The user is pressing against the screen
   *    border → treat it as being ON that edge (arm / keep open).
   *  - other edges of a maximized window: the mouse went to another monitor
   *    → leave immediately.
   *  - normal (non-maximized) window: probably the resize border → wait a
   *    moment; if the mouse does not come back, it really left.
   */

  function isFullscreen() {
    return (!!browserEl && /\b(fullscreen|isFullscreen)\b/.test(browserEl.className)) ||
      (window.innerWidth >= screen.width && window.innerHeight >= screen.height);
  }

  function isMaximized() {
    return isFullscreen() || (!!browserEl && /\bmaximized\b/.test(browserEl.className));
  }

  /**
   * Can the mouse NOT go any further across this edge?
   *  - top: only if nothing sits above the window – not on macOS (menu bar) unless in
   *    fullscreen, not with a top taskbar/panel (Windows, GNOME …) – screen.availTop tells us;
   *  - left/right: only on a single monitor;
   *  - bottom: never assumed (taskbars and docks usually live there).
   */
  function isWall(edge) {
    if (!isMaximized()) return false;
    if (edge === 'top') {
      if (PLATFORM === 'mac') return isFullscreen();
      return isFullscreen() || (screen.availTop || 0) <= 0;
    }
    if (edge === 'bottom') return false;
    return screen.isExtended === false;
  }

  function edgeDistance(edge, e) {
    return { top: e.clientY, bottom: window.innerHeight - 1 - e.clientY, left: e.clientX, right: window.innerWidth - 1 - e.clientX }[edge];
  }

  /** How close the mouse must stay to an armed edge (its trigger zone + some slack for the window frame). */
  function armReach(zone) {
    return settings.zones[zone.edge].triggerSize + TIMING.ENTRY_SLACK_PX;
  }

  function nearestEdgeWithin(e) {
    let best = null;
    for (const z of ZONES) {
      if (!canUse(z)) continue;
      const d = edgeDistance(z.edge, e);
      // Within reach of two edges (a corner): the zone order decides, like on the strips.
      if (d <= armReach(z) && (!best || zoneRank(z.edge) < zoneRank(best.z.edge))) best = { z, d };
    }
    return best ? best.z : null;
  }

  function exitEdgeOf(e) {
    const d = { top: e.clientY, bottom: window.innerHeight - 1 - e.clientY, left: e.clientX, right: window.innerWidth - 1 - e.clientX };
    return EDGES.reduce((a, b) => (d[a] <= d[b] ? a : b));
  }

  let frameTimer = 0;

  /** Is this point on the edge's bars (or its open tile)? */
  function pointOnZone(zone, x, y) {
    if (x == null || y == null) return false;
    const inside = r => r && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    if ((zone.state === 'open' || zone.state === 'closing') && inside(zone.tileGeom)) return true;
    return zone.els.some(el => inside(el.getBoundingClientRect()));
  }

  /*
   * Several Vivaldi windows (e.g. two side by side): leaving one over the shared edge
   * looks like the window frame, so its bar would wait. The window the mouse arrives in
   * tells the others right away – they close their bars as if the mouse left the window.
   */
  const windowsChannel = (() => { try { return new BroadcastChannel('better-autohide-windows'); } catch (err) { return null; } })();
  const WINDOW_TAG = Math.random().toString(36).slice(2);
  let pointerHere = false;
  let lastPresenceAt = 0;

  function announcePresence(why) {
    if (!windowsChannel || (pointerHere && Date.now() - lastPresenceAt < 5000)) return;
    if (Date.now() - lastPresenceAt < TIMING.WINDOW_PING_MS) return;
    pointerHere = true;
    lastPresenceAt = Date.now();
    try { windowsChannel.postMessage({ type: 'pointer-here', tag: WINDOW_TAG }); } catch (err) { /* ignore */ }
    log('mouse is in this window \u2013 told the other windows', why || '');
  }

  function onPointerInOtherWindow() {
    pointerHere = false;
    lastPresenceAt = 0;
    const now = Date.now();
    for (const z of ZONES) {
      if (z.state === 'armed') { disarm(z); continue; }
      if (z.state === 'idle' || z.holdReason === 'notify') continue;
      if (z.holdReason === 'drag' && z.holdUntil > now) continue;   // dragging a tab over to the other window
      if (isTyping(z)) continue;
      z.holdUntil = 0;
      z.holdReason = '';
      if (settings.closeOnWindowLeave) closeZone(z, true, 'mouse is in another Vivaldi window', true);
      else requestClose(z, settings.zones[z.edge].closeDelay, 'mouse is in another Vivaldi window');
    }
  }
  if (windowsChannel) {
    windowsChannel.onmessage = e => {
      if (e.data && e.data.type === 'pointer-here' && e.data.tag !== WINDOW_TAG && state.active) onPointerInOtherWindow();
    };
  }

  /** After a focus change nobody can tell which keys/buttons are still down – forget them. */
  function forgetInputState(why) {
    let changed = false;
    for (const k of MODIFIERS) {
      const st = keyState[k];
      if (st.held || st.releasedAt) changed = true;
      st.held = false; st.used = false; st.releasedAt = 0;
    }
    if (pageMouse.down) { pageMouse.down = false; changed = true; }
    if (changed) { log('keys and mouse buttons reset', why); updateIgnore(why); }
  }

  function onEdgeExit(e, from) {
    pointerHere = false;
    const edge = exitEdgeOf(e);
    if (isWall(edge)) {
      const zone = zones[edge];
      if (canUse(zone)) {
        if (zone.state === 'idle') arm(zone, null);
        else if (zone.state === 'closing') openZone(zone, 'back at the edge');
        hold(zone, 'wall', settings.staleHoverMs || TIMING.NC_HOLD_FALLBACK_MS);
      }
      if (from && from !== zone) requestClose(from, settings.zones[from.edge].closeDelay, 'mouse left');
      log(edge, 'pointer on the screen border (window frame) \u2013 counts as on the edge');
      return;
    }
    // Maximized, left/right with other monitors: the mouse went over to the neighbouring screen.
    if (isMaximized() && (edge === 'left' || edge === 'right')) { onWindowLeave(); return; }
    // Everything else – the resize border of a normal window, the macOS menu bar, a taskbar
    // or panel: the mouse is right at the edge, we just get no events there. If the bar of THAT
    // edge is closed, the user is most likely reaching for it (Vivaldi's own auto-hide reacts
    // there too) → start its open delay. Open bars (the user was already on them) get a short
    // grace period instead: coming back keeps them, else they close.
    const edgeZone = zones[edge];
    const reaching = settings.openOnEdgeExit && canUse(edgeZone) && (edgeZone.state === 'idle' || edgeZone.state === 'armed');
    for (const z of ZONES) {
      if (reaching && z === edgeZone) continue;
      if (z.state === 'armed') disarm(z);
      else if (z.state !== 'idle') hold(z, 'frame', TIMING.FRAME_GRACE_MS);
    }
    if (reaching) {
      if (edgeZone.state === 'idle') arm(edgeZone, null);
      hold(edgeZone, 'frame-edge', settings.zones[edge].openDelay + TIMING.FRAME_EDGE_HOLD_MS);
      log(edge, 'pointer in the resize border at this edge \u2013 counts as touching the edge');
    }
    clearTimeout(frameTimer);
    frameTimer = setTimeout(() => {
      for (const z of ZONES) {
        if (z.holdReason !== 'frame' || !z.holdUntil) continue;
        z.holdUntil = 0;
        z.holdReason = '';
        if (settings.closeOnWindowLeave) closeZone(z, true, 'left the window', true);
        else evaluate(z);
      }
    }, TIMING.FRAME_GRACE_MS);
    log('pointer on the window border or outside \u2013 waiting', TIMING.FRAME_GRACE_MS, 'ms');
  }

  /* ── Downloads ─────────────────────────────────────────────────────────
   * Vivaldi shows downloads in the Downloads panel or in a popup from a toolbar
   * button, and opens them by itself if "Display Downloads Automatically" is on.
   * We only make sure that edge is VISIBLE: shown when a download starts, kept
   * while it runs, hidden a little after the last one finished. Moving the mouse
   * onto it or clicking into the page ends that early ("dismissed").
   */
  const dl = { api: null, active: new Set(), dismissed: false };
  const DOWNLOAD_CONTROL = '[name*="download" i], [title*="download" i], [aria-label*="download" i]';
  const DOWNLOAD_BUTTON = '[data-name="DownloadButton"]';   // Vivaldi's own Downloads button (seen in 8.3) …
  const DOWNLOADS_POPUP = '.download-popout';               // … and the popup it opens, a child of #browser, not of the bar

  /** The edge where downloads show: a toolbar with a Downloads button outside the panel, else the panel's edge. */
  function downloadsZone() {
    const usable = ZONES.filter(z => canUse(z) && z.els.length);
    const own = usable.find(z => z.els.some(el => el.querySelector && el.querySelector(DOWNLOAD_BUTTON)));
    if (own) return own;
    const panelZone = usable.find(z => z.els.some(el => el.id === 'panels-container' || (el.querySelector && el.querySelector('#panels-container'))));
    const buttonZone = usable.find(z => z !== panelZone && z.els.some(el => el.querySelector && el.querySelector(DOWNLOAD_CONTROL)));
    return buttonZone || panelZone || null;
  }

  function showDownloads(why, ms) {
    const z = downloadsZone();
    if (!z || dl.dismissed) return;
    if ((z.state === 'open' || z.state === 'closing') && z.holdReason !== 'notify' && z.pointerInside) return;   // the user is on it
    if (z.state !== 'open') openZone(z, why);
    hold(z, 'notify', ms);
    log(z.edge, 'downloads: shown', why, `${Math.round(ms / 1000)} s`);
  }

  function onDownloadCreated(item) {
    if (!item || (item.state && item.state !== 'in_progress')) return;
    if (!dl.active.size) dl.dismissed = false;   // a new round of downloads
    dl.active.add(item.id);
    if (settings.dlShowOnStart) showDownloads('download started', settings.dlKeepWhileRunning ? TIMING.DL_KEEP_MAX_MS : TIMING.PANEL_NOTIFY_MS);
  }

  function onDownloadChanged(delta) {
    const st = delta && delta.state && delta.state.current;
    if (!st || st === 'in_progress' || !dl.active.delete(delta.id) || dl.active.size) return;
    // The last running download finished (or failed / was cancelled).
    const z = downloadsZone();
    const wasDismissed = dl.dismissed;
    dl.dismissed = false;
    if (!z) return;
    const ms = settings.dlHideAfterMs;
    if (z.holdReason === 'notify' && (z.state === 'open' || z.state === 'closing')) {
      z.notifyShorten = true;
      if (ms > 0) hold(z, 'notify', ms);
      else { releaseHold(z); evaluate(z); }
      log(z.edge, 'downloads: finished, hiding in', ms, 'ms');
    } else if (settings.dlShowOnFinish && (z.state === 'idle' || z.state === 'armed') && (wasDismissed || !settings.dlKeepWhileRunning || !settings.dlShowOnStart)) {
      showDownloads('download finished', ms || TIMING.PANEL_NOTIFY_MS);
    }
  }

  /** The user dealt with the shown downloads edge (mouse on and off it, page click) → normal behaviour. */
  function dismissDownloads(zone, why) {
    if (!dl.active.size || dl.dismissed || zone !== downloadsZone()) return;
    dl.dismissed = true;
    log(zone.edge, 'downloads: dismissed', why);
  }

  /** The open Downloads popup, if its button sits on this edge. */
  function downloadsPopupOf(zone) {
    const popup = document.querySelector(DOWNLOADS_POPUP);
    return popup && zone === downloadsZone() ? popup : null;
  }

  /*
   * The bar goes → its Downloads popup goes with it. Vivaldi only closes that popup on Escape,
   * a click elsewhere or its button; without us it would float over the page on its own.
   * We never remove it ourselves (React owns it): it gets the Escape key it already listens to.
   * Checked against Vivaldi 8.3; if a later version ignores it, the popup just stays until a click.
   */
  let closingPopup = false;
  let popupClosedAt = 0;
  function closeDownloadsPopup(zone) {
    const popup = downloadsPopupOf(zone);
    if (!popup || closingPopup) return;
    popupClosedAt = Date.now();
    closingPopup = true;       // our own key handlers must not take this for the user's Esc
    try {
      popup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true }));
      log(zone.edge, 'downloads: popup closed with the bar');
    } finally { closingPopup = false; }
  }

  function wireDownloads() {
    let api = null;
    try { api = window.chrome && chrome.downloads && chrome.downloads.onCreated ? chrome.downloads : null; } catch (err) { api = null; }
    if (!api) return;
    dl.api = api;
    try {
      api.onCreated.addListener(onDownloadCreated);
      api.onChanged.addListener(onDownloadChanged);
    } catch (err) { dl.api = null; log('downloads API unavailable', String(err)); }
  }

  /* ── Popups under an open bar (e.g. the Tab Button / Ctrl+Shift+A) ─────
   * Vivaldi opens popups next to their button. If that button sits on a hidden bar, the
   * popup appears right at the window edge – where our floating bar covers it once it
   * opens. So while a bar is open, such popups move next to it (CSS translate via
   * data-sah-push), and back when it closes. A popup under the mouse stays where it is.
   */
  const POPUP_CANDIDATES = '[role="dialog"], [role="menu"], [role="listbox"], .popup, [class*="popup" i], [class*="dropdown" i], .quick-command-container';
  const PUSH_SLACK_PX = 8;   // overlapping the bar by less than this = placed next to a button on it
  let pushQueued = false;

  function queuePushOverlays() {
    if (pushQueued) return;
    pushQueued = true;
    requestAnimationFrame(() => { pushQueued = false; pushOverlays(); });
  }

  /** The edge whose bar is shown (only one at a time; a closing one counts until it is gone). */
  function shownZone() {
    return ZONES.find(z => z.state === 'open') || ZONES.find(z => z.state === 'closing') || null;
  }

  function unpush(el) {
    el.removeAttribute('data-sah-push');
    el.style.removeProperty('--sah-push-x');
    el.style.removeProperty('--sah-push-y');
  }

  /** How far a popup (its rect without our push) must move to clear the open bar: [x, y], or null. */
  function pushFor(edge, g, r) {
    const gap = lookOf(edge).gap;
    if (r.right <= g.left || r.left >= g.right || r.bottom <= g.top || r.top >= g.bottom) return null;
    // Top/bottom: only popups starting at the window edge. Anything further in belongs to a button on the bar.
    if (edge === 'top') return r.top > g.top + PUSH_SLACK_PX ? null : [0, Math.ceil(g.bottom + gap - r.top)];
    if (edge === 'bottom') return r.bottom < g.bottom - PUSH_SLACK_PX ? null : [0, Math.floor(g.top - gap - r.bottom)];
    // Left/right: side bars are wide, so a popup would be covered wherever its button is.
    if (edge === 'left') {
      const x = Math.min(Math.ceil(g.right + gap - r.left), Math.floor(window.innerWidth - gap - r.right));
      return g.right - r.left > PUSH_SLACK_PX && x > 0 ? [x, 0] : null;
    }
    const x = Math.max(Math.floor(g.left - gap - r.right), Math.ceil(gap - r.left));
    return r.right - g.left > PUSH_SLACK_PX && x < 0 ? [x, 0] : null;
  }

  function pushOverlays() {
    const z = state.active ? shownZone() : null;
    const g = z && z.tileGeom;
    const done = new Set(), keep = new Set();
    for (const el of g ? document.querySelectorAll(POPUP_CANDIDATES) : []) {
      if (done.has(el) || el.closest('[class*="sah-"], [data-sah-zone]') || ZONES.some(q => q.els.some(b => b.contains(el)))) continue;
      // Only the outermost popup element counts.
      let top = el;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (p.matches(POPUP_CANDIDATES)) top = p;
      if (done.has(top)) continue;
      done.add(top);
      const cs = getComputedStyle(top);
      if ((cs.position !== 'fixed' && cs.position !== 'absolute') || cs.display === 'none' || cs.visibility === 'hidden') continue;
      const b = top.getBoundingClientRect();
      if (b.width < 40 || b.height < 20) continue;
      // Where it would be without our push – which may still be sliding, so ask for the current value.
      const [dx, dy] = top.hasAttribute('data-sah-push') ? [...(cs.translate.match(/-?[\d.]+(?=px)/g) || []).map(Number), 0, 0] : [0, 0];
      const push = pushFor(z.edge, g, { left: b.left - dx, right: b.right - dx, top: b.top - dy, bottom: b.bottom - dy });
      if (!push) continue;
      keep.add(top);
      // Measured mid-slide the result wobbles by a pixel – don't restart the slide for that.
      const old = ['x', 'y'].map(k => parseFloat(top.style.getPropertyValue(`--sah-push-${k}`)));
      if (top.hasAttribute('data-sah-push') && push.every((v, i) => Math.abs(v - old[i]) < 2)) continue;
      top.setAttribute('data-sah-push', '');
      top.style.setProperty('--sah-push-x', `${push[0]}px`);
      top.style.setProperty('--sah-push-y', `${push[1]}px`);
    }
    // Not needed any more → back, but never pull a popup away from under the mouse.
    for (const el of document.querySelectorAll('[data-sah-push]')) if (!keep.has(el) && !el.matches(':hover')) unpush(el);
  }

  /* ── Diagnosis: what is on screen (popups, overlays) a few seconds from now ── */
  function snapshot(seconds = 5) {
    setTimeout(() => {
      const out = [];
      for (const el of document.querySelectorAll('body *')) {
        if (out.length >= 80) break;
        const cs = getComputedStyle(el);
        if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
        const r = el.getBoundingClientRect();
        if (r.width < 40 || r.height < 20 || cs.display === 'none' || cs.visibility === 'hidden') continue;
        const path = [];
        for (let n = el; n && n !== document.body && path.length < 4; n = n.parentElement) {
          path.unshift(n.tagName.toLowerCase() + (n.id ? `#${n.id}` : '') + (typeof n.className === 'string' && n.className ? '.' + n.className.trim().split(/\s+/).slice(0, 3).join('.') : ''));
        }
        out.push({ path: path.join(' > '), role: el.getAttribute('role'), rect: [r.left, r.top, r.width, r.height].map(Math.round), z: cs.zIndex,
          inBar: ZONES.filter(q => q.els.some(b => b.contains(el))).map(q => q.edge).join(',') });
      }
      window.__betterAutoHideSnapshot = JSON.stringify({ version: VERSION, at: new Date().toISOString(), edges: Object.fromEntries(ZONES.map(q => [q.edge, q.state])), elements: out }, null, 1);
      console.log('[BetterAutoHide] snapshot ready: copy(window.__betterAutoHideSnapshot)');
    }, seconds * 1000);
    return `Open the popup now – snapshot in ${seconds} s, then run copy(window.__betterAutoHideSnapshot)`;
  }

  /* ── Leaving the window (monitor switch) ─────────────────────────────── */

  function onWindowLeave() {
    const now = Date.now();
    for (const z of ZONES) {
      if (z.state === 'armed') { disarm(z); continue; }
      if (z.state === 'idle') continue;
      if (!settings.closeOnWindowLeave) { requestClose(z, settings.zones[z.edge].closeDelay, 'left window'); continue; }
      if (z.holdReason === 'drag' && z.holdUntil > now) continue; // dragging a tab out of the window
      z.holdUntil = 0;
      if (isTyping(z)) continue;
      closeZone(z, true, 'left window');
    }
  }

  /** Focusing a bar off-screen might scroll a container – undo that. */
  function resetScroll() {
    requestAnimationFrame(() => {
      for (const el of [document.scrollingElement, document.getElementById('app'), browserEl, document.getElementById('main')]) {
        if (el && (el.scrollTop || el.scrollLeft)) { el.scrollTop = 0; el.scrollLeft = 0; }
      }
    });
  }

  /* ════════════════════════════════════════════════════════════════════════
   * 9. GLOBAL EVENTS
   * ════════════════════════════════════════════════════════════════════════ */

  function wireGlobalEvents() {
    const capture = true;

    document.addEventListener('pointerdown', e => {
      lastUiPointerDownAt = lastUiPointerAt = Date.now();
      const zone = pointerZoneOf(e.target);
      if (zone) zone.pointerAt = lastUiPointerDownAt;
      if (zone && e.target.closest && e.target.closest(MENU_TRIGGER)) hold(zone, 'menu', TIMING.MENU_HOLD_MS);
    }, capture);

    document.addEventListener('contextmenu', e => {
      const zone = pointerZoneOf(e.target);
      if (zone) hold(zone, 'menu', TIMING.MENU_HOLD_MS);
    }, capture);

    // Mouse is back in the UI after a menu closed / button released → release holds.
    document.addEventListener('pointermove', e => {
      noteKeys(e);   // ignore key: notice its release anywhere in the UI
      if (!pointerHere) announcePresence('mouse moved here');
      if (!e.buttons && pageMouse.down && e.target && e.target.tagName !== 'WEBVIEW') { pageMouse.down = false; updateIgnore('mouse back in the UI'); }
      const now = Date.now();
      if (e.movementX || e.movementY) {          // real movement (not a synthetic layout-change event)
        lastUiPointerAt = now;
        for (const z of ZONES) z.requireMove = false;
        const zone = pointerZoneOf(e.target);
        if (zone) zone.pointerAt = now;
        // An edge stays armed only while the mouse is on its strip (or in the window frame,
        // where we get no events at all) – moving anywhere else cancels the open delay.
        // Armed edges stay armed only while the mouse is close to them (strip + a little slack).
        for (const z of ZONES) if (z.state === 'armed' && zone !== z && edgeDistance(z.edge, e) > armReach(z)) disarm(z);
        // A stepped-aside (click-through) strip comes back as soon as the mouse is clearly elsewhere.
        for (const z of ZONES) if (z.passTimer && edgeDistance(z.edge, e) > armReach(z)) restoreStrip(z, false);
      }
      for (const z of ZONES) {
        if (!z.holdUntil) continue;
        if (z.holdReason === 'menu' && now - z.holdStart > 400) releaseHold(z);
        else if (z.holdReason === 'drag' && e.buttons === 0) releaseHold(z);
        else if (['nc', 'wall', 'frame', 'frame-edge'].includes(z.holdReason) && (e.movementX || e.movementY)) {
          releaseHold(z);                                  // back from the window frame / drag area
        }
      }
    }, { capture, passive: true });

    const releaseDrag = () => { for (const z of ZONES) if (z.holdReason === 'drag') releaseHold(z); };
    document.addEventListener('pointerup', e => {
      const zone = pointerZoneOf(e.target);
      if (zone) zone.pointerAt = Date.now();
      releaseDrag();
    }, capture);
    document.addEventListener('dragend', releaseDrag, capture);

    // Leaving a bar.
    document.addEventListener('pointerout', e => {
      lastUiPointerAt = Date.now();
      // A popup we moved aside stays put while the mouse is on it → check again now.
      if (e.target.closest && e.target.closest('[data-sah-push]')) queuePushOverlays();
      const from = pointerZoneOf(e.target);
      if (!e.relatedTarget && !e.buttons && nearWindowEdge(e)) { onEdgeExit(e, from); return; }
      if (!from) return;
      const to = pointerZoneOf(e.relatedTarget);
      if (to === from) return;                                   // still inside the same bar
      from.pointerInside = false;
      if (from.holdReason === 'notify') { from.holdUntil = 0; from.holdReason = ''; dismissDownloads(from, 'mouse left it'); }
      if (e.buttons) { hold(from, 'drag', TIMING.DRAG_HOLD_MS); return; }
      if (!e.relatedTarget) {
        // "Left the document" in the middle of the window. Still over the bar = a window-drag
        // area of this very bar (Windows treats those as outside) → it is still on the bar.
        // Anywhere else (macOS reports moving into the web page or another window like this)
        // it really left.
        if (pointOnZone(from, e.clientX, e.clientY)) {
          hold(from, 'nc', settings.staleHoverMs || TIMING.NC_HOLD_FALLBACK_MS);
          log(from.edge, 'pointer on a window-drag area – still on the bar');
          return;
        }
        requestClose(from, settings.zones[from.edge].closeDelay, 'mouse left (to the page or another window)');
        return;
      }
      requestClose(from, settings.zones[from.edge].closeDelay, 'mouse left');
    }, capture);

    // Coming back into a bar that is about to close.
    document.addEventListener('pointerover', e => {
      lastUiPointerAt = Date.now();
      releaseHolds('nc');
      releaseHolds('wall');
      releaseHolds('frame');
      releaseHolds('frame-edge');
      const zone = pointerZoneOf(e.target);
      for (const z of ZONES) z.pointerInside = z === zone;
      if (zone) zone.pointerAt = lastUiPointerAt;
      // An armed edge stays armed only while the mouse is close to it (strip + slack).
      for (const z of ZONES) if (z.state === 'armed' && z !== zone && edgeDistance(z.edge, e) > armReach(z)) disarm(z);
      // Coming INTO the window from outside (another monitor, the desktop, a resize border):
      // close to an edge that counts as touching it – the strip itself may lie inside the
      // operating system's resize border and never see the mouse. Moving on inward cancels.
      // Careful: coming back from the web page (another process) ALSO arrives without relatedTarget –
      // landing on an open bar that way is the user moving on that bar, not entering the window.
      if (!e.relatedTarget && !e.buttons && !(zone && zone.state !== 'idle')) {
        const near = nearestEdgeWithin(e);
        if (near && near.state === 'idle') { arm(near, e); if (near.state === 'armed') log(near.edge, 'mouse entered the window at this edge'); }
      }
      if (zone && zone.state === 'closing') openZone(zone, 're-entered');
    }, capture);

    // Mouse left the whole window (also from a spot that is not on a bar).
    HTML.addEventListener('mouseleave', e => { if (nearWindowEdge(e) && !e.buttons) onEdgeExit(e, null); });

    // The window lost focus (Alt+Tab, click on another monitor's app …).
    // Focus moving INTO the web page also blurs our document, but then it still has focus.
    window.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.hasFocus()) return;
        // Keys released in another app (Alt+Tab, Ctrl+arrow for macOS Spaces …) are never reported here.
        forgetInputState('window lost focus');
        for (const z of ZONES) {
          if (z.state === 'armed') { disarm(z); continue; }
          if (z.state === 'idle' || !settings.closeOnWindowLeave) continue;
          // A dialog on top of Vivaldi (e.g. "Leave site?" after closing a tab) takes the focus
          // while the mouse is still on the tab bar – keep the bar the mouse is actually on.
          if (z.pointerInside && isHovered(z)) { log(z.edge, 'window lost focus, but the mouse is on this bar \u2013 stays'); continue; }
          closeZone(z, true, 'window lost focus');
        }
      }, 0);
    });

    document.addEventListener('visibilitychange', () => { if (document.hidden) closeAll(true, 'window hidden'); else reassertMacButtonsSoon('window visible'); });
    window.addEventListener('focus', () => { forgetInputState('window got focus'); reassertMacButtonsSoon('window focused'); });
    window.addEventListener('blur', () => reassertMacButtonsSoon('window lost focus'));
    setInterval(() => reassertMacButtons('periodic'), TIMING.MAC_BUTTONS_REASSERT_MS);
    wireVivaldiEvents();
    wireDownloads();

    document.addEventListener('focusin', e => {
      focusAt = Date.now();
      reassertMacButtonsSoon('focus changed');
      const target = e.target;
      const zone = zoneOf(target);
      if (zone) {
        // Keyboard focus moved into a bar (Ctrl+L, F6, a web panel …) → show it.
        // Not when Vivaldi only hands the focus back (e.g. to the address field) because we closed its Downloads popup.
        const handedBack = Date.now() - popupClosedAt < TIMING.POPUP_FOCUS_BACK_MS && lastKeyAt < popupClosedAt;
        if (settings.revealOnFocus && canUse(zone) && zone.state !== 'open') { if (!handedBack) openZone(zone, 'focus'); resetScroll(); }
        return;
      }
      if (target && target.tagName === 'WEBVIEW' && settings.closeOnPageFocus) {
        // A click on a tab also focuses the page – that is not a "click into the page".
        if (Date.now() - lastUiPointerDownAt < TIMING.UI_CLICK_WINDOW_MS) return;
        // Neither is closing a tab (middle click): Vivaldi focuses the next tab's page a moment
        // later while the mouse is still on the tab bar. Keep bars the mouse is actually on.
        const now = Date.now();
        for (const z of ZONES) {
          if (z.state === 'idle') continue;
          // Switching tabs (click, wheel, Ctrl+Tab …) while the mouse is on the tab bar keeps it open.
          if (z.pointerInside && isHovered(z)) continue;
          closeZone(z, true, 'page focused');
        }
      }
    }, capture);

    document.addEventListener('focusout', e => {
      const zone = zoneOf(e.target);
      if (zone) setTimeout(() => evaluate(zone), 0);
    }, capture);

    // Ignore key pressed while a zone is already counting down (only seen while the UI has focus).
    document.addEventListener('keydown', e => {
      noteKeys(e);   // ignore key pressed while the UI has focus → zones out of the way at once
      for (const z of ZONES) if (z.state === 'armed' && ignoring(z, e)) { disarm(z); log(z.edge, 'ignore key pressed'); }
    }, capture);
    document.addEventListener('keyup', noteKeys, capture);

    document.addEventListener('keydown', e => {
      if (closingPopup) return;
      lastKeyAt = Date.now();
      const a = document.activeElement;
      if (e.key === 'Escape' && !isTextEntry(a) && !dialog) { closeAll(true, 'Esc'); return; }
      // Typing into a focused but hidden field (e.g. after the bar auto-closed) → show it again.
      const zone = zoneOf(a);
      if (zone && isTextEntry(a) && settings.revealOnFocus && zone.state !== 'open') openZone(zone, 'typing');
    }, capture);

    window.addEventListener('resize', () => queueScan('window resized'));

  }

  function wireObservers() {
    const root = document.getElementById('app') || document.body;

    new MutationObserver(mutations => {
      let layout = false;
      // Our own elements (tiles, colour probe) come and go during a scan – they must not
      // trigger another scan, or the mod would relayout in an endless loop.
      const ours = nd => nd.nodeType === 1 && nd.classList && (nd.classList.contains('sah-tile') || nd.classList.contains('sah-probe'));
      for (const m of mutations) {
        if ([...m.addedNodes, ...m.removedNodes].every(ours) && (m.addedNodes.length || m.removedNodes.length)) continue;
        const tg = m.target;
        if (tg === browserEl || tg.id === 'main' || tg.id === 'header' ||
            (tg.classList && tg.classList.contains('inner') && tg.parentElement && tg.parentElement.id === 'main')) {
          layout = true;
          break;
        }
        for (const list of [m.addedNodes, m.removedNodes]) {
          for (const nd of list) {
            if (nd.nodeType === 1 && (nd.id === 'browser' || nd.matches(BAR_SELECTOR))) { layout = true; break; }
            if (nd.nodeType === 1 && nd.isConnected) watchNewPanel(nd);
          }
          if (layout) break;
        }
        if (layout) break;
      }
      if (layout) queueScan('DOM changed');
      if (shownZone()) queuePushOverlays();   // a popup appeared while a bar is open
      queueSettingsSync();
    }).observe(root, { childList: true, subtree: true });

    browserClassObserver = new MutationObserver(() => {
      const native = detectNativeAutoHide();
      if (native !== state.nativeActive) {
        log('Vivaldi UI Auto-hide is', native ? 'ON – pausing' : 'off – resuming');
        applyAll(true);
        followUpScans('Vivaldi auto-hide toggled');
        return;
      }
      if (layoutSignature() !== lastLayoutSig) queueScan('layout class changed');
    });
    browserClassObserver.observe(browserEl, { attributes: true, attributeFilter: ['class'] });
  }

  /* ════════════════════════════════════════════════════════════════════════
   * 10. SETTINGS UI (same component inline in Vivaldi's settings and as a dialog)
   * ════════════════════════════════════════════════════════════════════════ */

  function nextId() { return `sah-ctl-${++uid}`; }

  function checkboxRow(label, get, set, bind) {
    const id = nextId();
    const cb = h('input', { type: 'checkbox', id });
    cb.addEventListener('change', () => set(cb.checked));
    bind(() => { cb.checked = !!get(); });
    return h('div', { class: 'sah-row sah-check' }, cb, h('label', { for: id, text: label }));
  }

  /**
   * Slider + free number field. The slider covers the sensible range; the
   * field accepts anything up to the hard limit (and units like "17s").
   */
  /** `isDisabled` (optional): greys the row out, e.g. per-edge appearance while the global one applies. */
  function rangeRow(label, unit, lim, parse, get, set, bind, hint, isDisabled) {
    const id = nextId();
    const range = h('input', { type: 'range', id, min: lim.min, max: lim.sliderMax, step: lim.step });
    const num = h('input', { type: 'text', class: 'sah-num', inputmode: 'decimal', spellcheck: 'false', 'aria-label': label, title: t('numberHint') });
    const row = h('div', { class: 'sah-row sah-range-row' },
      h('label', { for: id, text: label }),
      range,
      h('span', { class: 'sah-numwrap' }, num, h('span', { class: 'sah-unit', text: unit })),
      h('small', { class: 'sah-over', text: t('beyondSlider') }),
      hint ? h('small', { class: 'sah-hint', text: hint }) : null);

    const syncRange = v => {
      range.value = String(Math.min(v, lim.sliderMax));
      row.classList.toggle('sah-beyond', v > lim.sliderMax);
    };
    const commit = v => { num.classList.remove('sah-invalid'); set(v); syncRange(v); };

    range.addEventListener('input', () => { const v = Number(range.value); num.value = String(v); commit(v); });
    num.addEventListener('input', () => {
      const v = parse(num.value, lim);
      if (v == null) { num.classList.add('sah-invalid'); return; }
      commit(v);
    });
    num.addEventListener('change', () => {
      const v = parse(num.value, lim);
      num.classList.remove('sah-invalid');
      num.value = String(v == null ? get() : v); // invalid input → back to the stored value
    });
    num.addEventListener('keydown', e => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const cur = parse(num.value, lim) ?? get();
      const step = lim.step * (e.shiftKey ? 10 : 1);
      const v = Math.min(lim.hardMax, Math.max(lim.min, cur + (e.key === 'ArrowUp' ? step : -step)));
      num.value = String(v);
      commit(v);
    });

    bind(() => {
      const v = get();
      if (document.activeElement !== num) { num.value = String(v); num.classList.remove('sah-invalid'); }
      syncRange(v);
      const off = !!(isDisabled && isDisabled());
      range.disabled = off;
      num.disabled = off;
      row.classList.toggle('sah-disabled', off);
    });
    return row;
  }

  /**
   * The five appearance controls. `target(s)` returns the look object to edit
   * (settings.look or settings.zones[edge].look); `isDisabled` greys them out.
   */
  function lookRows(target, bind, isDisabled, withHints) {
    const get = key => () => target(settings)[key];
    const set = key => v => update(s => { target(s)[key] = v; });
    return [
      rangeRow(t('barOpacity'), '%', LIMITS.opacity, parsePercent, get('opacity'), set('opacity'), bind, null, isDisabled),
      rangeRow(t('barBlur'), 'px', LIMITS.blur, parsePx, get('blur'), set('blur'), bind, null, isDisabled),
      rangeRow(t('tileGap'), 'px', LIMITS.gap, parsePx, get('gap'), set('gap'), bind, withHints ? t('tileGapHint') : null, isDisabled),
      rangeRow(t('tileRadius'), 'px', LIMITS.radius, parsePx, get('radius'), set('radius'), bind, withHints ? t('tileRadiusHint') : null, isDisabled),
      rangeRow(t('animationMs'), 'ms', LIMITS.anim, parseDuration, get('animationMs'), set('animationMs'), bind, null, isDisabled),
    ];
  }

  /** Turning "per edge" on starts every edge from the global ignore key (unless edges were already set). */
  function setIgnorePerEdge(on) {
    update(s => {
      s.ignorePerEdge = on;
      if (on && EDGES.every(e => s.zones[e].ignoreModifier === 'none')) {
        for (const e of EDGES) { s.zones[e].ignoreModifier = s.ignoreModifier; s.zones[e].ignoreReleaseMs = s.ignoreReleaseMs; }
      }
    });
  }

  /** "Keep ignoring after release" slider – only shown once a key is picked. */
  function releaseRow(getKey, get, set, bind) {
    const row = h('div', { class: 'sah-ignore-release' },
      rangeRow(t('ignoreReleaseMs'), 'ms', LIMITS.ignoreRelease, parseDuration, get, set, bind, t('ignoreReleaseHint')));
    bind(() => { row.hidden = getKey() === 'none'; });
    return row;
  }

  /** "Same key as the instant-open key" warning under an ignore-key picker. */
  function conflictNote(get, bind) {
    const note = h('small', { class: 'sah-hint sah-block sah-warn sah-ignore-conflict' });
    const alt = h('small', { class: 'sah-hint sah-block sah-warn sah-ignore-alt', text: t('ignoreAltNote') });
    bind(() => {
      const key = get();
      const same = key !== 'none' && key === settings.instantModifier;
      note.hidden = !same;
      note.textContent = same && settings.requireModifier ? t('ignoreConflictRequire') : t('ignoreConflict');
      alt.hidden = !(key === 'alt' && PLATFORM !== 'mac');
    });
    return h('div', {}, note, alt);
  }

  /** Turning "per edge" on starts every edge from the global look (unless edges were already customised). */
  function setLookPerEdge(on) {
    update(s => {
      s.lookPerEdge = on;
      const looks = EDGES.map(e => JSON.stringify(s.zones[e].look));
      const untouched = looks.every(l => l === looks[0]);
      if (on && untouched) for (const e of EDGES) s.zones[e].look = clone(s.look);
    });
  }

  /** Keycap-style picker for the instant-open key. */
  function keyLabel(m) {
    if (m === 'meta') return t(PLATFORM === 'mac' ? 'mod_meta_mac' : 'mod_meta_linux');
    if (PLATFORM === 'mac' && m !== 'none') return t(`mod_${m}_mac`);
    return t(`mod_${m}`);
  }

  function keyRow(label, hint, get, set, bind) {
    const offered = MODIFIERS.filter(m => m !== 'meta' || PLATFORM !== 'win');
    const keys = offered.map(m => h('button', { type: 'button', class: 'sah-key', role: 'radio', 'data-key': m, text: keyLabel(m) }));
    for (const k of keys) k.addEventListener('click', () => set(k.getAttribute('data-key')));
    bind(() => {
      for (const k of keys) {
        const on = k.getAttribute('data-key') === get();
        k.classList.toggle('sah-key-on', on);
        k.setAttribute('aria-checked', String(on));
      }
    });
    return h('div', { class: 'sah-row sah-key-row' },
      h('span', { class: 'sah-key-label', text: label }),
      h('div', { class: 'sah-keys', role: 'radiogroup', 'aria-label': label }, keys),
      h('small', { class: 'sah-hint sah-block', text: hint }));
  }

  /** Which edge cards are expanded – a UI preference, kept apart from the settings. */
  const UI_STATE_KEY = 'smartAutoHide.ui.v1';
  function uiState() {
    try { return JSON.parse(localStorage.getItem(UI_STATE_KEY) || '{}') || {}; } catch (err) { return {}; }
  }
  function setCardOpen(edge, open) {
    const st = uiState();
    st.open = { ...(st.open || {}), [edge]: open };
    try { localStorage.setItem(UI_STATE_KEY, JSON.stringify(st)); } catch (err) { /* ignore */ }
  }

  /**
   * One edge = one collapsible card (<details>): collapsed it shows the edge
   * name and a one-line summary, expanded all its settings. Starts collapsed;
   * the open/closed state is remembered.
   */
  /**
   * Order of the edges where trigger zones overlap. With "choose myself" off it
   * shows the automatic order (shortest "Show after" first) and can't be edited.
   */
  function priorityList(bind) {
    const list = h('ol', { class: 'sah-priority' });
    const move = (edge, dir) => update(st => {
      const p = st.priority;
      const i = p.indexOf(edge);
      const j = i + dir;
      if (j < 0 || j >= p.length) return;
      [p[i], p[j]] = [p[j], p[i]];
    });
    bind(() => {
      const custom = settings.customPriority;
      const order = zoneOrder();
      const focused = list.contains(document.activeElement) ? document.activeElement.getAttribute('data-move') : null;
      list.classList.toggle('sah-auto', !custom);
      list.replaceChildren(...order.map((edge, i) => {
        const arrow = (dir, sym, label) => h('button', {
          type: 'button', class: 'sah-btn sah-arrow', text: sym, title: t(label), 'aria-label': `${t(`edge_${edge}`)}: ${t(label)}`,
          'data-move': `${edge}:${dir}`, disabled: !custom || (dir < 0 ? i === 0 : i === order.length - 1),
          onclick: () => move(edge, dir),
        });
        return h('li', { 'data-edge': edge },
          h('span', { class: 'sah-priority-name', text: t(`edge_${edge}`) }),
          custom ? null : h('small', { class: 'sah-hint', text: `${settings.zones[edge].openDelay} ms` }),
          arrow(-1, '\u25b2', 'moveUp'),
          arrow(1, '\u25bc', 'moveDown'));
      }));
      // Keep the keyboard focus on the moved edge's arrow (or its other arrow at the end of the list).
      if (focused) {
        const [edge] = focused.split(':');
        const btn = list.querySelector(`[data-move="${focused}"]:not([disabled])`) || list.querySelector(`li[data-edge="${edge}"] .sah-arrow:not([disabled])`);
        if (btn) btn.focus();
      }
    });
    return list;
  }

  function zoneCard(edge, bind) {
    const z = () => settings.zones[edge];
    const setZ = (key, v) => update(s => { s.zones[edge][key] = v; });
    const status = h('span', { class: 'sah-summary-status' });
    const summary = h('summary', { class: 'sah-summary' },
      h('span', { class: 'sah-chevron', 'aria-hidden': 'true' }),
      h('span', { class: 'sah-summary-title', text: t(`edge_${edge}`) }),
      status);
    const detected = h('div', { class: 'sah-detected' });
    const solidNote = h('small', { class: 'sah-hint sah-block sah-solid-note', text: t('solidNote') });
    // Per-edge appearance: only present while "Set appearance per edge" is on (values are kept).
    // Per-edge ignore key: only present while "Choose the ignore key per edge" is on.
    const edgeIgnore = h('div', { class: 'sah-edge-ignore' },
      keyRow(t('ignoreModifier'), t('ignoreModifierHint'), () => z().ignoreModifier, v => setZ('ignoreModifier', v), bind),
      conflictNote(() => z().ignoreModifier, bind),
      releaseRow(() => z().ignoreModifier, () => z().ignoreReleaseMs, v => setZ('ignoreReleaseMs', v), bind));
    const lookSection = h('div', { class: 'sah-edge-look' },
      h('h4', { class: 'sah-subhead', text: t('edgeLook') }),
      h('small', { class: 'sah-hint sah-block', text: t('lookHint') }),
      lookRows(st => st.zones[edge].look, bind, null, false));
    const card = h('details', { class: 'sah-zone', 'data-edge': edge }, summary,
      h('div', { class: 'sah-zone-body' },
        detected,
        checkboxRow(t('zoneEnabled'), () => z().enabled, v => setZ('enabled', v), bind),
        rangeRow(t('openDelay'), 'ms', LIMITS.delay, parseDuration, () => z().openDelay, v => setZ('openDelay', v), bind, t('openDelayHint')),
        rangeRow(t('closeDelay'), 'ms', LIMITS.delay, parseDuration, () => z().closeDelay, v => setZ('closeDelay', v), bind, t('closeDelayHint')),
        rangeRow(t('triggerSize'), 'px', LIMITS.trigger, parsePx, () => z().triggerSize, v => setZ('triggerSize', v), bind, t('triggerSizeHint')),
        checkboxRow(t('clickThrough'), () => z().clickThrough, v => setZ('clickThrough', v), bind),
        h('small', { class: 'sah-hint sah-block sah-check-hint', text: t('clickThroughHint') }),
        edgeIgnore,
        solidNote,
        lookSection));
    card.open = !!(uiState().open || {})[edge];
    card.addEventListener('toggle', () => setCardOpen(edge, card.open));
    bind(() => {
      const names = zones[edge].items.map(i => i.bar.name[LANG] || i.bar.name.en);
      const noBar = state.browserWindow && !names.length;
      detected.hidden = !state.browserWindow;
      detected.textContent = names.length ? `${t('detectedHere')} ${names.join(', ')}` : t('noBarHere');
      lookSection.hidden = !settings.lookPerEdge;
      edgeIgnore.hidden = !settings.ignorePerEdge;
      solidNote.hidden = !(zones[edge].solid && state.browserWindow);
      status.textContent = noBar ? t('statusNoBar')
        : !z().enabled ? t('statusOff')
        : `${t('statusShow')} ${z().openDelay} ms · ${t('statusHide')} ${z().closeDelay} ms · ${z().triggerSize} px`
          + (z().clickThrough ? ` · ${t('statusClickThrough')}` : '')
          + (settings.ignorePerEdge && z().ignoreModifier !== 'none' ? ` · ${t('statusIgnore')}: ${keyLabel(z().ignoreModifier)}` : '');
      card.classList.toggle('sah-empty', noBar);
      card.classList.toggle('sah-off', !z().enabled);
    });
    return card;
  }

  function buildSettingsUI(mode) {
    const refreshers = [];
    const bind = fn => { refreshers.push(fn); };
    const setKey = key => v => update(s => { s[key] = v; });

    // Global appearance: shown while it applies; replaced by a note when "per edge" is on.
    const globalLook = h('div', { class: 'sah-global-look' },
      h('p', { class: 'sah-hint-line', text: t('lookHint') }),
      lookRows(st => st.look, bind, null, true));
    const perEdgeNote = h('p', { class: 'sah-note', text: t('perEdgeActive') });
    bind(() => { globalLook.hidden = settings.lookPerEdge; perEdgeNote.hidden = !settings.lookPerEdge; });
    const windowNote = h('p', { class: 'sah-note', text: t('settingsWindow') });
    bind(() => { windowNote.hidden = state.browserWindow; });
    const warning = h('p', { class: 'sah-warning', role: 'alert', text: t('nativeWarning') });
    bind(() => { warning.hidden = !state.nativeActive; });

    // Forum request: open ONLY with the key held – only meaningful once a key is chosen.
    const requireRow = h('div', { class: 'sah-require' },
      checkboxRow(t('requireModifier'), () => settings.requireModifier, setKey('requireModifier'), bind),
      h('small', { class: 'sah-hint sah-block', text: t('requireModifierHint') }));
    bind(() => { requireRow.hidden = settings.instantModifier === 'none'; });
    // Ignore key: here for all edges – or, per edge, inside each edge card.
    const globalIgnore = h('div', { class: 'sah-ignore-global' },
      keyRow(t('ignoreModifier'), t('ignoreModifierHint'), () => settings.ignoreModifier, setKey('ignoreModifier'), bind),
      conflictNote(() => settings.ignoreModifier, bind),
      releaseRow(() => settings.ignoreModifier, () => settings.ignoreReleaseMs, setKey('ignoreReleaseMs'), bind));
    bind(() => { globalIgnore.hidden = settings.ignorePerEdge; });
    // macOS only: the native window buttons.
    const macButtonsRow = h('div', { class: 'sah-mac-only' },
      checkboxRow(t('hideMacButtons'), () => settings.hideMacButtons, setKey('hideMacButtons'), bind),
      h('small', { class: 'sah-hint sah-block sah-check-hint', text: t('hideMacButtonsHint') }));
    const macPosSelect = h('select', { class: 'sah-select sah-macpos', 'aria-label': t('macButtonsPosition') },
      MAC_POSITIONS.map(v => h('option', { value: v, text: t(`macpos_${v}`) })));
    macPosSelect.addEventListener('change', () => {
      update(st => { st.macButtonsPosition = macPosSelect.value; });
      previewTop();
    });
    bind(() => { if (macPosSelect.value !== settings.macButtonsPosition) macPosSelect.value = settings.macButtonsPosition; });
    macButtonsRow.append(
      h('div', { class: 'sah-row' }, h('label', { text: t('macButtonsPosition') }), macPosSelect),
      h('small', { class: 'sah-hint sah-block', text: t('macButtonsPositionHint') }));
    bind(() => { macButtonsRow.hidden = PLATFORM !== 'mac'; });
    // Downloads (only if Vivaldi gives us its downloads API).
    const dlGroup = h('div', { class: 'sah-group sah-downloads' },
      h('h3', { text: t('downloads') }),
      h('small', { class: 'sah-hint sah-block', text: t('downloadsHint') }),
      checkboxRow(t('dlShowOnStart'), () => settings.dlShowOnStart, setKey('dlShowOnStart'), bind),
      checkboxRow(t('dlKeepWhileRunning'), () => settings.dlKeepWhileRunning, setKey('dlKeepWhileRunning'), bind),
      rangeRow(t('dlHideAfterMs'), 'ms', LIMITS.dlHide, parseDuration, () => settings.dlHideAfterMs, setKey('dlHideAfterMs'), bind, ''),
      checkboxRow(t('dlShowOnFinish'), () => settings.dlShowOnFinish, setKey('dlShowOnFinish'), bind));
    bind(() => { dlGroup.hidden = !dl.api; });

    // Sync & backup.
    const syncRow = h('div', { class: 'sah-sync' },
      checkboxRow(t('syncWithVivaldi'), () => settings.syncWithVivaldi, v => { update(st => { st.syncWithVivaldi = v; }); if (v) syncPull('switched on'); }, bind),
      h('small', { class: 'sah-hint sah-block sah-check-hint', text: t('syncHint') }));
    bind(() => { syncRow.hidden = !syncStorage; });   // no chrome.storage.sync → nothing to offer
    const backupMsg = h('p', { class: 'sah-hint-line sah-backup-msg', 'aria-live': 'polite' });
    const say = (text, bad) => { backupMsg.textContent = text; backupMsg.classList.toggle('sah-bad', !!bad); };
    const exportBtn = h('button', { type: 'button', class: 'sah-btn', text: t('exportBtn'),
      onclick: () => { try { downloadExport(); say(t('exported')); } catch (err) { say(String(err && err.message || err), true); } } });
    const importInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true, class: 'sah-import-file' });
    importInput.addEventListener('change', () => {
      const file = importInput.files && importInput.files[0];
      importInput.value = '';
      if (!file) return;
      file.text().then(text => { importSettings(text); say(t('imported')); }).catch(() => say(t('importFailed'), true));
    });
    const importBtn = h('button', { type: 'button', class: 'sah-btn', text: t('importBtn'), onclick: () => importInput.click() });
    const rescanBtn = h('button', { type: 'button', class: 'sah-btn', text: t('rescan'), onclick: () => scan('button') });
    // Destructive → red, and it needs a second click within 4 s.
    const resetBtn = h('button', { type: 'button', class: 'sah-btn sah-btn-danger', text: t('reset') });
    let resetArmed = 0;
    const disarmReset = () => { clearTimeout(resetArmed); resetArmed = 0; resetBtn.textContent = t('reset'); resetBtn.classList.remove('sah-danger'); };
    resetBtn.addEventListener('click', () => {
      if (!resetArmed) {
        resetBtn.textContent = t('resetConfirm');
        resetBtn.classList.add('sah-danger');
        resetArmed = setTimeout(disarmReset, 4000);
        return;
      }
      disarmReset();
      resetSettings();
    });

    const root = h('section', {
      class: `sah-settings sah-mode-${mode}${mode === 'inline' ? ' setting-section' : ''}`,
      'data-sah-ui': mode,
    },
      h('h2', { class: 'sah-title' }, t('title'), h('span', { class: 'sah-badge', text: `Mod · v${VERSION}` })),
      h('p', { class: 'sah-intro', text: `${t('intro')} ${t('globalHint')}` }),
      windowNote,
      warning,
      checkboxRow(t('enabled'), () => settings.enabled, setKey('enabled'), bind),
      h('div', { class: 'sah-zones' }, EDGES.map(edge => zoneCard(edge, bind))),
      h('div', { class: 'sah-group' },
        h('h3', { text: t('behaviour') }),
        ['closeOnWindowLeave', 'closeOnPageFocus', 'keepOpenWhileTyping', 'revealOnFocus', 'clickEdgeOpensNow', 'openOnEdgeExit']
          .map(key => checkboxRow(t(key), () => settings[key], setKey(key), bind)),
        keyRow(t('instantModifier'), t('instantModifierHint'), () => settings.instantModifier, setKey('instantModifier'), bind),
        requireRow,
        globalIgnore,
        checkboxRow(t('ignorePerEdge'), () => settings.ignorePerEdge, setIgnorePerEdge, bind),
        h('small', { class: 'sah-hint sah-block sah-check-hint', text: t('ignorePerEdgeHint') }),
        rangeRow(t('staleHoverMs'), 'ms', LIMITS.stale, parseDuration, () => settings.staleHoverMs, setKey('staleHoverMs'), bind, t('staleHoverHint')),
        macButtonsRow,
        h('h4', { class: 'sah-subhead', text: t('priorityHead') }),
        checkboxRow(t('customPriority'), () => settings.customPriority, setKey('customPriority'), bind),
        h('small', { class: 'sah-hint sah-block sah-check-hint', text: t('priorityHint') }),
        priorityList(bind),
        rangeRow(t('handoffMs'), 'ms', LIMITS.handoff, parseDuration, () => settings.handoffMs, setKey('handoffMs'), bind, t('handoffHint'))),
      h('div', { class: 'sah-group' },
        h('h3', { text: t('appearance') }),
        checkboxRow(t('lookPerEdge'), () => settings.lookPerEdge, setLookPerEdge, bind),
        h('p', { class: 'sah-hint-line', text: t('lookPerEdgeHint') }),
        perEdgeNote,
        globalLook),
      dlGroup,
      h('div', { class: 'sah-group' },
        h('h3', { text: t('syncBackup') }),
        syncRow,
        h('div', { class: 'sah-row sah-actions' }, exportBtn, importBtn, importInput),
        backupMsg),
      h('div', { class: 'sah-group' },
        h('h3', { text: t('troubleshooting') }),
        checkboxRow(t('debug'), () => settings.debug, setKey('debug'), bind),
        h('div', { class: 'sah-row sah-actions' }, rescanBtn, resetBtn),
        h('p', { class: 'sah-hint-line', text: t('rightClickHint') })));

    const ui = {
      root,
      refresh() { for (const fn of refreshers) fn(); },
      destroy() { root.remove(); uis.delete(ui); },
    };
    ui.refresh();
    uis.add(ui);
    return ui;
  }

  function refreshUIs() {
    for (const ui of [...uis]) {
      if (!ui.root.isConnected) { uis.delete(ui); continue; }
      ui.refresh();
    }
  }

  /* ── Inline in Vivaldi's settings page (Settings → Appearance) ──────── */

  function queueSettingsSync() {
    if (settingsSyncTimer) return;
    settingsSyncTimer = setTimeout(() => { settingsSyncTimer = 0; syncSettingsPage(); }, 250);
  }

  function syncSettingsPage() {
    const sections = SETTINGS_PAGE
      ? [...document.querySelectorAll('section.setting-section:not(.sah-settings)')]
      : [];
    let anchor = sections.find(s => {
      const head = s.querySelector('h1, h2, h3, h4, header');
      return head && SETTINGS_ANCHOR.test(head.textContent || '');
    }) || sections.find(s => SETTINGS_ANCHOR.test((s.textContent || '').slice(0, 400)));

    if (!anchor) {
      if (inlineUI) { inlineUI.destroy(); inlineUI = null; }
      if (settings.debug && sections.length) {
        const heads = sections.map(s => (s.querySelector('h1, h2, h3, h4, header')?.textContent || '').trim().slice(0, 60));
        const sig = heads.join('|');
        if (sig !== lastHeadingDebug) {
          lastHeadingDebug = sig;
          log('Settings page open, but no "UI Auto-hide" section found. Headings:', heads);
        }
      }
      return;
    }
    if (inlineUI && inlineUI.root.isConnected && inlineUI.root.parentElement === anchor.parentElement) return;
    if (inlineUI) inlineUI.destroy();
    inlineUI = buildSettingsUI('inline');
    anchor.after(inlineUI.root);
    log('settings embedded in Vivaldi settings');
  }

  /* ── Floating dialog (right-click on any screen edge) ───────────────── */

  function openDialog() {
    if (dialog) return;
    const ui = buildSettingsUI('dialog');
    const closeBtn = h('button', { type: 'button', class: 'sah-btn sah-close', 'aria-label': t('close'), title: t('close'), text: '×' });
    const box = h('div', { class: 'sah-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('title') }, closeBtn, ui.root);
    const backdrop = h('div', { class: 'sah-backdrop' }, box);
    closeBtn.addEventListener('click', closeDialog);
    backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) closeDialog(); });
    backdrop.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeDialog(); } });
    document.body.appendChild(backdrop);
    dialog = { backdrop, ui };
    closeBtn.focus();
  }

  function closeDialog() {
    if (!dialog) return;
    dialog.backdrop.remove();
    dialog.ui.destroy();
    dialog = null;
  }

  /* ════════════════════════════════════════════════════════════════════════
   * 11. INIT & PUBLIC API
   * ════════════════════════════════════════════════════════════════════════ */

  try { wrapMacButtons(); } catch (_) { /* never break Vivaldi */ }

  let initTries = 0;

  function init() {
    try {
      if (!refreshBrowserEl() || !document.body) {
        // Vivaldi renders its UI after this script runs → wait up to ~15 s.
        if (++initTries <= 150) setTimeout(init, 100);
        else console.warn('[BetterAutoHide] #browser not found – mod not started.');
        return;
      }
      PLATFORM = detectPlatform();
      dynStyle = h('style', { id: 'sah-dynamic' });
      document.head.appendChild(dynStyle);
      settings = loadSettings();
      lastShared = JSON.stringify(portable(settings));
      wireSettingsSync();
      wireGlobalEvents();
      wireObservers();
      applyAll(true);
      pullSettings('startup');
      syncPull('startup');
      followUpScans('startup');
      console.info(`[BetterAutoHide] v${VERSION} running. Settings: Vivaldi Settings → Appearance, or right-click a screen edge.`);
    } catch (err) {
      console.error('[BetterAutoHide] failed to start – Vivaldi is unaffected.', err);
    }
  }

  // Console API. `SmartAutoHide` is the pre-rename name, kept as an alias.
  window.BetterAutoHide = window.SmartAutoHide = Object.freeze({
    version: VERSION,
    openSettings: openDialog,
    get settings() { return clone(settings); },
    reset: resetSettings,
    /** e.g. BetterAutoHide.set({ tileGap: 0, zones: { left: { openDelay: 300, opacity: 90 } } }) */
    set: patch => update(s => {
      const merge = (dst, src) => {
        for (const [k, v] of Object.entries(src || {})) {
          if (v && typeof v === 'object' && dst[k] && typeof dst[k] === 'object') merge(dst[k], v); else dst[k] = v;
        }
      };
      merge(s, patch);
    }),
    debug: (on = true) => update(s => { s.debug = !!on; }),
    /** Diagnosis: lists popups/overlays on screen N seconds from now (open the popup in between). */
    snapshot,
    /** JSON of the shareable settings (same as "Export to file"). */
    exportSettings,
    /** Takes what exportSettings() returned. */
    importSettings,
    rescan: () => scan('manual'),
    status,
    /** Everything needed for a bug report:  copy(BetterAutoHide.report())  in the UI console. */
    report: () => JSON.stringify({
      version: VERSION,
      time: new Date().toISOString(),
      userAgent: navigator.userAgent,
      language: navigator.language,
      viewport: [window.innerWidth, window.innerHeight, window.devicePixelRatio],
      browserClasses: browserEl ? browserEl.className : null,
      status: status(),
      colors: colorReport(),
      layout: layoutReport(),
      settings,
      sync: { available: !!syncStorage, savedAt: getSavedAt(), ...syncState },
      downloads: { api: !!dl.api, running: dl.active.size, dismissed: dl.dismissed, edge: (downloadsZone() || {}).edge || null },
      vivaldiEvents: { keyboard: keyboardApiSeen },
      macButtons: { api: !!macButtons.orig, vivaldiWants: macButtons.wanted, applied: macButtons.applied, hidden: macButtons.hidden, autoHidePreset: autoHideMacPosition(), vivaldiCalls: macButtons.calls.slice(), reasserts: macButtons.reasserts },
      trace,
    }, null, 1),
  });

  /** Where bars, tiles and their big inner parts really are – to fix size/clipping problems. */
  function layoutReport() {
    const r = el => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round).join(','); };
    const desc = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.classList.length ? '.' + [...el.classList].slice(0, 3).join('.') : '');
    const out = { viewport: [window.innerWidth, window.innerHeight], edges: {} };
    for (const z of ZONES) {
      if (!z.items.length) continue;
      out.edges[z.edge] = {
        state: z.state,
        tile: z.tile ? r(z.tile) : null,
        target: z.tileGeom ? [z.tileGeom.left, z.tileGeom.top, z.tileGeom.width, z.tileGeom.height].map(Math.round).join(',') : null,
        bars: z.items.map(it => {
          const cs = getComputedStyle(it.el);
          // the deepest big descendants – shows which part sticks out of the bar
          const parts = [...it.el.querySelectorAll('*')].filter(d => {
            const b = d.getBoundingClientRect();
            return b.height > 40 && b.width > 40;
          }).slice(0, 25).map(d => `${desc(d)} ${r(d)} ${getComputedStyle(d).height}/${d.style.height || '-'}`);
          return { bar: desc(it.el), rect: r(it.el), cssHeight: cs.height, inlineHeight: it.el.style.height || null, parts };
        }),
      };
    }
    return out;
  }

  /** Theme variables and the colour chosen per edge – to fix colour mismatches. */
  function colorReport() {
    const vars = browserEl ? getComputedStyle(browserEl) : null;
    const theme = {};
    for (const n of ['--colorBg', '--colorBgDark', '--colorBgDarker', '--colorBgLight', '--colorBgLighter',
      '--colorBgAlpha', '--colorBgAlphaBlur', '--colorBgAlphaHeavy', '--colorBgIntense',
      '--colorAccentBg', '--colorAccentBgDark', '--colorFg', '--colorTabBar', '--colorHighlightBg']) {
      theme[n] = vars ? vars.getPropertyValue(n).trim() : '';
    }
    const edges = {};
    for (const z of ZONES) {
      if (!z.items.length) continue;
      edges[z.edge] = {
        tile: z.colorInfo,
        solid: z.solid,
        bars: z.items.map(it => ({ bar: it.bar.sel, ownBackground: it.ownBg, clearedParts: (it.clear || []).length, innerSolidPart: it.inner ? { tag: it.inner.el.tagName.toLowerCase() + '.' + [...it.inner.el.classList].join('.'), color: it.inner.color } : null })),
      };
    }
    return {
      theme, edges,
      vivaldiAutoHide: vivaldiLook ? { value: vivaldiLook.value, color: vivaldiLook.color, blur: vivaldiLook.blur, selector: vivaldiLook.selector } : null,
      vivaldiAutoHideRules: vivaldiRules,
    };
  }

  function status() {
    return {
      active: state.active,
      browserWindow: state.browserWindow,
      platform: PLATFORM,
      fullscreen: isFullscreen(),
      vivaldiAutoHideOn: state.nativeActive,
      settingsStorage: chromeStorage ? 'chrome.storage.local' : 'localStorage',
      maximized: isMaximized(),
      settingsPage: SETTINGS_PAGE,
      edges: Object.fromEntries(EDGES.map(e => [e, {
        state: zones[e].state,
        bars: zones[e].items.map(i => i.bar.sel),
        staysOpenBecause: zones[e].state === 'idle' ? '' : stayReason(zones[e]),
      }])),
      candidates: lastCandidates,
      pageInsets,
    };
  }

  stylesheetReady.then(init);
})();
