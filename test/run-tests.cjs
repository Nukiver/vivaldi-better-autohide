/**
 * Behaviour tests for Better Auto-Hide against test/mock-vivaldi.html.
 *
 *   npm install          (installs Playwright)
 *   npx playwright install chromium   (once, or set CHROME_PATH to an installed Chrome)
 *   npm test
 *
 * These tests check the mod's own logic (state machine, geometry, settings UI).
 * They do not replace testing in a real Vivaldi.
 */
'use strict';
const path = require('path');
const http = require('http');
const fs = require('fs');
const { chromium } = require('playwright');

// Serve the repo over http so that several pages share one origin – like all Vivaldi windows do.
const ROOT = path.resolve(__dirname, '..');
const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'text/plain';
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
  fs.createReadStream(file).pipe(res);
});
let BASE = '';
let URL = '';
const results = [];
let page;

async function test(name, fn) {
  try { await fn(); results.push([true, name]); console.log('  ✔', name); }
  catch (err) { results.push([false, name]); console.log('  ✖', name, '\n     ', err.message); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const attr = name => page.evaluate(n => document.documentElement.getAttribute(n), name);
const rect = sel => page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; }, sel);
const status = () => page.evaluate(() => window.SmartAutoHide.status());
const settings = () => page.evaluate(() => window.SmartAutoHide.settings);

let ctx;
async function freshPage() {
  if (page) await page.close();
  page = await ctx.newPage();
  page.on('pageerror', e => { throw new Error('page error: ' + e.message); });
  await page.goto(URL);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => window.SmartAutoHide && document.documentElement.hasAttribute('data-sah-active'));
  await sleep(100);
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${server.address().port}`;
  URL = `${BASE}/test/mock-vivaldi.html`;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  // One context = one profile: all pages share storage, like all windows of one Vivaldi profile.
  // Screen larger than the window, like a maximized window above a taskbar (not fullscreen).
  ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, screen: { width: 1920, height: 1080 } });
  // Simulate the author's setup: several monitors side by side.
  await ctx.addInitScript(() => Object.defineProperty(screen, 'isExtended', { get: () => true }));
  await freshPage(browser);
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

  console.log('Layout');
  await test('idle means idle: no layout scans while nothing changes', async () => {
    await sleep(3000);                                              // let startup follow-up scans pass
    const since = await page.evaluate(() => performance.now() / 1000);
    await sleep(2000);
    const scans = await page.evaluate(s => JSON.parse(window.SmartAutoHide.report()).trace.filter(l => parseFloat(l) >= s && / scan /.test(l)).length, since);
    assert(scans === 0, `${scans} scans in 2 s without any change`);
  });
  await test('fresh install (no saved settings): settings UI opens without errors', async () => {
    const r = await page.evaluate(() => {
      try { window.SmartAutoHide.openSettings(); } catch (e) { return 'error: ' + e.message; }
      const ok = !!document.querySelector('.sah-dialog .sah-zone[data-edge="left"] .sah-range-row');
      document.querySelector('.sah-dialog .sah-close').click();
      return ok ? 'ok' : 'no controls';
    });
    assert(r === 'ok', r);
    const look = await page.evaluate(() => window.SmartAutoHide.settings.zones.left.look);
    assert(look && look.opacity === 80 && look.gap === 6, 'per-edge look missing: ' + JSON.stringify(look));
  });
  await test('loads its own stylesheet (window.html only gets <script> lines, as in the Modding Vivaldi guide)', async () => {
    const r = await page.evaluate(() => {
      const links = [...document.querySelectorAll('link[rel="stylesheet"]')].filter(l => /smart-autohide\.css/.test(l.href));
      return { n: links.length, ours: links[0] && links[0].dataset.sah, applied: !!links[0] && !!links[0].sheet,
        stripFixed: getComputedStyle(document.querySelector('.sah-strip')).position };
    });
    assert(r.n === 1 && r.ours === 'stylesheet' && r.applied && r.stripFixed === 'fixed', JSON.stringify(r));
  });
  await test('detects bars per edge (layout-agnostic)', async () => {
    const s = await status();
    assert(s.active, 'mod not active');
    assert(s.edges.top.bars.join() === '.mainbar,.bookmark-bar', 'top: ' + s.edges.top.bars);
    assert(s.edges.left.bars.join() === '.tabbar-wrapper', 'left: ' + s.edges.left.bars);
    assert(s.edges.right.bars.join() === '#panels-container', 'right: ' + s.edges.right.bars);
    assert(s.edges.bottom.bars.length === 0, 'bottom should be empty (status bar off)');
  });
  await test('hidden bars are off-screen and the page fills the window', async () => {
    const mb = await rect('.mainbar'), bb = await rect('.bookmark-bar'), tb = await rect('.tabbar-wrapper'), pc = await rect('#panels-container'), wc = await rect('#webview-container');
    assert(mb.b <= 0 && bb.b <= 0, `top bars visible: ${mb.b}/${bb.b}`);
    assert(tb.r <= 0, 'tab bar visible ' + tb.r);
    assert(pc.x >= 1600, 'panels visible ' + pc.x);
    assert(wc.x === 0 && wc.y === 0 && wc.w === 1600 && wc.h === 900, 'webview-container ' + JSON.stringify(wc));
  });
  await test('no trigger strip at an edge without toolbar', async () => {
    const n = await page.evaluate(() => document.querySelectorAll('.sah-strip').length);
    assert(n === 3, 'expected 3 strips, got ' + n);
  });

  console.log('Open delay / passing by');
  await test('passing over the left edge quickly (monitor switch) does NOT open', async () => {
    await page.mouse.move(800, 450);
    await page.mouse.move(1, 450);
    await sleep(60);
    await page.mouse.move(600, 450);
    await sleep(600);
    assert((await attr('data-sah-left')) === null, 'left opened');
  });
  await test('resting at the left edge opens after the delay', async () => {
    await page.mouse.move(1, 450);
    await sleep(250);
    assert((await attr('data-sah-left')) === null, 'opened too early');
    await sleep(300);
    assert((await attr('data-sah-left')) === 'open', 'did not open');
    await sleep(250);
    const tb = await rect('.tabbar-wrapper');
    // floating tile: 6 px gap, full height (top bars are auto-hidden too)
    assert(Math.round(tb.x) === 6 && Math.round(tb.y) === 6 && Math.round(tb.w) === 250 && Math.round(tb.h) === 888, 'tab bar tile ' + JSON.stringify(tb));
  });
  await test('staying on the open bar keeps it open', async () => {
    await page.mouse.move(120, 400);
    await sleep(900);
    assert((await attr('data-sah-left')) === 'open', 'closed while hovered');
  });
  await test('leaving the bar closes after the close delay (not before)', async () => {
    await page.mouse.move(900, 450);
    await sleep(150);
    assert((await attr('data-sah-left')) === 'open', 'closed too early');
    await sleep(450);
    assert((await attr('data-sah-left')) === null, 'did not close');
  });
  await test('top edge: both top bars slide in as one floating tile', async () => {
    await page.mouse.move(800, 1);
    await sleep(400);
    assert((await attr('data-sah-top')) === 'open', 'top did not open');
    await sleep(250);
    const mb = await rect('.mainbar'), bb = await rect('.bookmark-bar');
    assert(Math.round(mb.y) === 6 && Math.round(mb.x) === 6 && Math.round(bb.y) === 53 && Math.round(mb.w) === 1588, `mainbar ${mb.x}/${mb.y}/${mb.w}, bookmarks ${bb.y}`);
    const radius = await page.evaluate(() => [getComputedStyle(document.querySelector('.mainbar')).borderRadius, getComputedStyle(document.querySelector('.bookmark-bar')).borderRadius]);
    assert(radius[0] === '6px 6px 0px 0px' && radius[1] === '0px 0px 10px 10px', 'bar corners ' + radius);
    await page.mouse.move(800, 600);
    await sleep(700);
    assert((await attr('data-sah-top')) === null, 'top did not close');
  });
  await test('clicking the edge opens immediately', async () => {
    await page.mouse.move(1599, 300);
    await page.mouse.down(); await page.mouse.up();
    await sleep(30);
    assert((await attr('data-sah-right')) === 'open', 'right did not open on click');
    await page.mouse.move(800, 300);
    await sleep(800);
  });

  console.log('Anti-stuck');
  await test('clicking into the page closes everything at once', async () => {
    await page.mouse.move(800, 1); await sleep(400);
    assert((await attr('data-sah-top')) === 'open', 'precondition');
    await page.mouse.move(800, 400);                                // onto the page (close delay still running)
    await page.evaluate(() => {
      // Real Vivaldi: the click goes to another process; we only see the focus change.
      document.getElementById('page').focus();
    });
    await sleep(50);
    assert((await attr('data-sah-top')) === null, 'top still open');
  });
  await test('clicking a tab (which focuses the page) does NOT close the tab bar', async () => {
    await page.mouse.move(1, 450); await sleep(550);
    await page.click('#tab2');
    await sleep(300);
    assert((await attr('data-sah-left')) === 'open', 'tab bar closed on tab click');
    await page.mouse.move(900, 450); await sleep(700);
  });
  await test('leaving the window closes immediately', async () => {
    await page.mouse.move(1, 450); await sleep(550);
    assert((await attr('data-sah-left')) === 'open', 'precondition');
    await page.evaluate(() => {
      const el = document.querySelector('#tab1');
      el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, clientX: -3, clientY: 450, relatedTarget: null }));
    });
    await sleep(30);
    assert((await attr('data-sah-left')) === null, 'still open after leaving the window');
  });
  await test('watchdog closes a bar whose "mouse left" event was lost', async () => {
    await page.evaluate(() => {
      // Open via keyboard focus, then blur without any pointer event.
      document.getElementById('panel-search').focus();
    });
    await sleep(50);
    assert((await attr('data-sah-right')) === 'open', 'focus did not reveal');
    await page.evaluate(() => document.getElementById('panel-search').blur());
    await page.mouse.move(800, 450);
    await sleep(1200);
    assert((await attr('data-sah-right')) === null, 'watchdog did not close');
  });
  await test('Esc closes everything', async () => {
    await page.mouse.move(800, 1); await sleep(400);
    await page.keyboard.press('Escape');
    await sleep(30);
    assert((await attr('data-sah-top')) === null, 'Esc did not close');
    await page.mouse.move(800, 450); await sleep(500);
  });

  console.log('Typing guard');
  await test('stays open while typing in the address bar, even with the mouse away', async () => {
    await page.mouse.move(800, 1); await sleep(400);
    await page.click('#url');
    await page.keyboard.type('vivaldi forum');
    await page.mouse.move(800, 600);
    await sleep(1200);
    assert((await attr('data-sah-top')) === 'open', 'closed while typing');
  });
  await test('...and closes once typing has been idle for a while', async () => {
    await sleep(6500);
    assert((await attr('data-sah-top')) === null, 'still open after typing idle');
  });
  await test('typing into the (hidden) focused field shows the bar again', async () => {
    await page.keyboard.type('x');
    await sleep(30);
    assert((await attr('data-sah-top')) === 'open', 'did not reveal on typing');
    await page.evaluate(() => document.getElementById('page').focus());
    await sleep(50);
  });

  console.log('Fixes 0.2.0');
  await test('one background tile per edge, bars transparent (no seam), theme colour', async () => {
    await page.mouse.move(800, 300); await sleep(500);              // let the previous test's cooldown pass
    await page.mouse.move(800, 1); await sleep(400);
    const r = await page.evaluate(() => {
      const tile = document.querySelectorAll('.sah-tile[data-sah-tile="top"]');
      const cs = el => getComputedStyle(el);
      const t = tile[0], tr = t.getBoundingClientRect();
      return {
        tiles: tile.length,
        tileBg: cs(t).backgroundColor, tileBlur: cs(t).backdropFilter, tileRadius: cs(t).borderRadius,
        tileRect: [tr.x, tr.y, tr.width, tr.height].map(Math.round).join(','),
        barBg: [cs(document.querySelector('.mainbar')).backgroundColor, cs(document.querySelector('.bookmark-bar')).backgroundColor],
        barBlur: cs(document.querySelector('.mainbar')).backdropFilter,
        source: window.SmartAutoHide.status().edges.top,
        report: JSON.parse(window.SmartAutoHide.report()).colors.edges.top.tile,
      };
    });
    assert(r.tiles === 1, 'tiles ' + r.tiles);
    assert(r.barBg.every(b => b === 'rgba(0, 0, 0, 0)') && r.barBlur === 'none', 'bars not transparent: ' + r.barBg + ' / ' + r.barBlur);
    assert(r.tileRect === '6,6,1588,77', 'tile rect ' + r.tileRect);   // +1 px below the bookmarks
    // the colour Vivaldi's own auto-hide uses (read from its CSS), at our 80 %
    assert(r.tileBg === 'rgba(60, 50, 70, 0.8)', 'tile colour ' + r.tileBg + ' ' + JSON.stringify(r.report));
    assert(/blur\(20px\)/.test(r.tileBlur), 'no frosted glass on the tile: ' + r.tileBlur);
    // corners facing the window edge are capped by the 6 px gap
    assert(r.tileRadius === '6px 6px 10px 10px', 'tile radius ' + r.tileRadius);
    await page.mouse.move(800, 600); await sleep(700);
  });
  await test('every edge uses the same colour (Vivaldi\u2019s auto-hide colour); translucent inner parts are cleared', async () => {
    await page.mouse.move(1, 450); await sleep(550);
    const r = await page.evaluate(() => ({
      bg: getComputedStyle(document.querySelector('.sah-tile[data-sah-tile="left"]')).backgroundColor,
      inner: getComputedStyle(document.getElementById('tabs-tabbar-container')).backgroundColor,
    }));
    assert(r.bg === 'rgba(60, 50, 70, 0.8)', 'left tile ' + r.bg);
    assert(r.inner === 'rgba(0, 0, 0, 0)', 'semi-transparent tab list not cleared: ' + r.inner);
    await page.mouse.move(900, 450); await sleep(700);
  });
  await test('without Vivaldi auto-hide styles every edge uses the theme background (--colorBg)', async () => {
    await page.evaluate(() => { document.getElementById('vivaldi-autohide-css').sheet.disabled = true; window.SmartAutoHide.rescan(); });
    await page.mouse.move(1, 450); await sleep(550);
    const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.sah-tile[data-sah-tile="left"]')).backgroundColor);
    await page.evaluate(() => { document.getElementById('vivaldi-autohide-css').sheet.disabled = false; window.SmartAutoHide.rescan(); });
    assert(bg === 'rgba(54, 53, 54, 0.8)', 'left tile ' + bg);
    await page.mouse.move(900, 450); await sleep(700);
  });
  await test('a panel with its own solid background makes its edge solid in exactly that colour', async () => {
    await page.mouse.move(1599, 450); await sleep(600);
    const r = await page.evaluate(() => {
      const t = document.querySelector('.sah-tile[data-sah-tile="right"]');
      return { bg: getComputedStyle(t).backgroundColor, blur: getComputedStyle(t).backdropFilter,
        innerRadius: getComputedStyle(document.querySelector('.panel-group')).borderRadius };
    });
    assert(r.bg === 'rgb(64, 64, 64)' && r.blur === 'none', JSON.stringify(r));
    // the panel is the inner (left) part of the tile → it gets the tile's left corners
    assert(r.innerRadius === '10px 0px 0px 10px', 'panel corners ' + r.innerRadius);
    await page.mouse.move(800, 450); await sleep(700);
  });
  await test('opacity applies to the tile; 100 % switches the blur off', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ look: { opacity: 60 } }));
    const v = await page.evaluate(() => getComputedStyle(document.querySelector('.sah-tile[data-sah-tile="top"]')).backgroundColor);
    assert(v === 'rgba(60, 50, 70, 0.6)', v);
    await page.evaluate(() => window.SmartAutoHide.set({ look: { opacity: 100 } }));
    const glass = await page.evaluate(() => getComputedStyle(document.querySelector('.sah-tile[data-sah-tile="top"]')).backdropFilter);
    assert(glass === 'none', 'glass should be off when solid: ' + glass);
    await page.evaluate(() => window.SmartAutoHide.set({ look: { opacity: 80 } }));
  });
  await test('gap 0: the tile is really flush (outer corners square, inner corners round)', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ look: { gap: 0 } }));
    const r = await page.evaluate(() => {
      const t = document.querySelector('.sah-tile[data-sah-tile="top"]');
      const tr = t.getBoundingClientRect();
      return { radius: getComputedStyle(t).borderRadius, rect: [tr.y, tr.x, tr.width].map(Math.round).join(',') };
    });
    assert(r.radius === '0px 0px 10px 10px', 'radius ' + r.radius);
    await page.evaluate(() => window.SmartAutoHide.set({ look: { gap: 6 } }));
  });
  await test('a bar that is rendered with 0 px and sized later (no DOM change) is detected', async () => {
    await page.evaluate(() => {
      // Like Vivaldi: a bar is (re)rendered empty first, then sized via style only.
      const old = document.querySelector('.tabbar-wrapper');
      const fresh = old.cloneNode(true);
      fresh.removeAttribute('data-sah-zone'); fresh.removeAttribute('data-sah-id');
      fresh.querySelector('#tabs-tabbar-container').style.width = '0px';
      old.replaceWith(fresh);
    });
    await sleep(3000);                                            // let the follow-up scans pass
    assert((await status()).edges.left.bars.length === 0, 'zero-width bar listed');
    await page.evaluate(() => { document.getElementById('tabs-tabbar-container').style.width = '250px'; });
    await sleep(400);
    const s = await status();
    assert(s.edges.left.bars.join() === '.tabbar-wrapper', 'not detected: ' + JSON.stringify(s.candidates));
  });
  await test('anti-stuck timeout closes a bar the browser still reports as hovered', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ staleHoverMs: 1500 }));
    await page.mouse.move(800, 1); await sleep(300);
    await page.mouse.move(800, 20); await sleep(200);           // on the bar, then the mouse "freezes"
    assert((await attr('data-sah-top')) === 'open', 'precondition');
    await sleep(1000);
    assert((await attr('data-sah-top')) === 'open', 'closed too early');
    await sleep(1400);
    assert((await attr('data-sah-top')) === null, 'not closed by anti-stuck timeout');
  });
  await test('...and does not flicker back open while the mouse rests at the edge', async () => {
    await page.mouse.move(800, 1); await sleep(300);              // reopen
    assert((await attr('data-sah-top')) === 'open', 'precondition');
    await sleep(2600);                                            // stale close while resting at the edge
    assert((await attr('data-sah-top')) === null, 'not closed');
    await sleep(600);
    assert((await attr('data-sah-top')) === null, 'flickered back open without mouse movement');
    await page.mouse.move(801, 1); await sleep(300);              // real movement → opens again
    assert((await attr('data-sah-top')) === 'open', 'did not reopen after moving');
    await page.mouse.move(800, 600); await sleep(700);
    await page.evaluate(() => window.SmartAutoHide.set({ staleHoverMs: 6000 }));
  });
  await test('window-drag area inside a bar does not close it', async () => {
    await page.mouse.move(800, 1); await sleep(300);
    await page.mouse.move(800, 25); await sleep(100);
    await page.evaluate(() => document.querySelector('.mainbar').dispatchEvent(
      new PointerEvent('pointerout', { bubbles: true, clientX: 800, clientY: 25, relatedTarget: null })));
    await sleep(800);
    assert((await attr('data-sah-top')) === 'open', 'closed on drag area');
    assert((await status()).edges.top.staysOpenBecause === 'hold:nc', 'drag area not recognised as part of the bar');
    await page.mouse.move(800, 600);                              // back from the drag area onto the page
    await sleep(700);
    assert((await attr('data-sah-top')) === null, 'did not close after leaving the drag area');
  });
  await test('leaving a maximized window sideways (other monitor) closes immediately', async () => {
    await page.mouse.move(1, 450); await sleep(550);
    assert((await attr('data-sah-left')) === 'open', 'precondition');
    await page.evaluate(() => document.querySelector('#tab1').dispatchEvent(
      new PointerEvent('pointerout', { bubbles: true, clientX: 5, clientY: 450, relatedTarget: null })));
    await sleep(30);
    assert((await attr('data-sah-left')) === null, 'still open');
    await page.mouse.move(800, 450); await sleep(500);
  });
  await test('report() contains a trace of decisions', async () => {
    const r = JSON.parse(await page.evaluate(() => window.SmartAutoHide.report()));
    assert(r.version === '0.8.13' && r.trace.length > 10 && r.status.candidates.length >= 4, 'report incomplete');
    assert(r.trace.some(l => l.includes('anti-stuck')), 'no anti-stuck entry in trace');
  });

  console.log('Window frame & layout (0.4.0)');
  const exitAt = (sel, x, y) => page.evaluate(([sel, x, y]) => {
    const el = document.querySelector(sel);
    el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, clientX: x, clientY: y, relatedTarget: null }));
    el.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false, clientX: x, clientY: y, relatedTarget: null }));
  }, [sel, x, y]);
  await test('maximized: touching the top pixel (window frame) keeps the top bar open', async () => {
    await page.mouse.move(800, 1); await sleep(400);
    assert((await attr('data-sah-top')) === 'open', 'precondition');
    await exitAt('.sah-strip[data-edge="top"]', 800, 0);           // Windows: top row = frame
    await sleep(900);
    assert((await attr('data-sah-top')) === 'open', 'closed by the window frame');
    assert((await status()).edges.top.staysOpenBecause === 'hold:wall', 'not treated as the edge');
    await page.mouse.move(800, 30); await sleep(700);              // back down onto the bar
    assert((await attr('data-sah-top')) === 'open', 'closed after coming back from the frame');
    await page.mouse.move(800, 600); await sleep(700);
    assert((await attr('data-sah-top')) === null, 'did not close on the page');
  });
  await test('maximized: going straight into the top pixel still opens the bar (no flash)', async () => {
    await page.mouse.move(800, 1);                                  // enters the strip → armed
    await exitAt('.sah-strip[data-edge="top"]', 800, 0);           // ...and immediately into the frame
    await sleep(350);
    assert((await attr('data-sah-top')) === 'open', 'disarmed by the frame');
    await page.mouse.move(800, 600); await sleep(700);
  });
  await test('normal window: resize border waits a moment, then closes', async () => {
    await page.evaluate(() => document.getElementById('browser').classList.remove('maximized'));
    await sleep(200);
    await page.mouse.move(1, 450); await sleep(550);
    assert((await attr('data-sah-left')) === 'open', 'precondition');
    await exitAt('#tab1', 2, 450);
    await sleep(250);
    assert((await attr('data-sah-left')) === 'open', 'closed instantly on the resize border');
    await sleep(500);
    assert((await attr('data-sah-left')) === null, 'did not close after leaving the window');
  });
  await test('normal window: coming back from the resize border keeps the bar open', async () => {
    await page.mouse.move(1, 450); await sleep(550);
    await page.mouse.move(100, 450); await sleep(50);
    await exitAt('#tab1', 2, 450);
    await sleep(150);
    await page.mouse.move(120, 460);                                // back on the tab bar
    await sleep(900);
    assert((await attr('data-sah-left')) === 'open', 'closed although the mouse came back');
    await page.mouse.move(900, 450); await sleep(700);
    await page.evaluate(() => document.getElementById('browser').classList.add('maximized'));
    await sleep(200);
  });
  await test('normal window (default): leaving the window over an edge does NOT open that edge', async () => {
    await page.evaluate(() => document.getElementById('browser').classList.remove('maximized'));
    await sleep(200);
    await page.mouse.move(300, 450); await sleep(100);
    await exitAt('#page', 3, 450);                                  // out through the left border
    await sleep(700);
    assert((await attr('data-sah-left')) === null, 'opened on leaving the window');
  });
  await test('normal window (option on): slowly reaching the edge through the resize border opens the bar', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ openOnEdgeExit: true }));
    await page.mouse.move(300, 450); await sleep(100);
    await exitAt('#page', 3, 450);                                  // into Windows' resize border at the left
    await sleep(150);
    assert((await attr('data-sah-left')) === null, 'opened before the delay');
    await sleep(400);
    assert((await attr('data-sah-left')) === 'open', 'did not open from the resize border');
    await page.mouse.move(120, 450); await sleep(900);              // onto the bar
    assert((await attr('data-sah-left')) === 'open', 'closed although the mouse is on the bar');
    await page.mouse.move(900, 450); await sleep(700);
  });
  await test('normal window: touching the resize border and coming straight back does not open', async () => {
    await page.mouse.move(300, 450); await sleep(100);
    await exitAt('#page', 3, 450);
    await sleep(100);
    await page.mouse.move(310, 450);                                // back onto the page
    await sleep(600);
    assert((await attr('data-sah-left')) === null, 'opened although the mouse came back to the page');
    await page.evaluate(() => window.SmartAutoHide.set({ openOnEdgeExit: false }));
    await page.evaluate(() => document.getElementById('browser').classList.add('maximized'));
    await sleep(200);
  });
  await test('only one toolbar at a time: opening the top closes the left (like Vivaldi)', async () => {
    await page.mouse.move(1, 450); await sleep(550);
    assert((await attr('data-sah-left')) === 'open', 'precondition');
    await page.mouse.move(100, 200); await page.mouse.move(100, 1);  // up along the tab bar to the top edge
    await sleep(250);
    assert((await attr('data-sah-top')) === null, 'hand-over delay ignored: top opened at once');
    await sleep(300);   // 150 ms + 300 ms hand-over; the left bar's close delay (350 ms) has NOT stopped it
    assert((await attr('data-sah-top')) === 'open' && (await attr('data-sah-left')) === null,
      `top ${await attr('data-sah-top')}, left ${await attr('data-sah-left')}`);
    await page.mouse.move(800, 600); await sleep(700);
  });
  await test('settings: edge cards start collapsed, show a summary and remember being opened', async () => {
    const r = await page.evaluate(() => {
      window.SmartAutoHide.openSettings();
      const card = document.querySelector('.sah-dialog .sah-zone[data-edge="top"]');
      return { open: card.open, status: card.querySelector('.sah-summary-status').textContent };
    });
    assert(!r.open, 'card should start collapsed');
    assert(/150 ms .* 350 ms .* 3 px/.test(r.status), 'summary ' + r.status);
    await page.click('.sah-dialog .sah-zone[data-edge="left"] summary');
    await page.click('.sah-dialog .sah-close');
    const reopened = await page.evaluate(() => {
      window.SmartAutoHide.openSettings();
      return document.querySelector('.sah-dialog .sah-zone[data-edge="left"]').open;
    });
    assert(reopened, 'open state not remembered');
  });
  await test('appearance: global by default, the per-edge sections are not shown', async () => {
    const r = await page.evaluate(() => {
      const ui = document.querySelector('.sah-dialog .sah-settings');
      const edge = ui.querySelector('.sah-zone[data-edge="left"] .sah-edge-look');
      const global = ui.querySelector('.sah-global-look');
      return { edgeHidden: edge.hidden && edge.offsetParent === null, globalShown: !global.hidden && global.offsetParent !== null,
        rows: edge.querySelectorAll('.sah-range-row').length };
    });
    assert(r.edgeHidden && r.globalShown && r.rows === 5, JSON.stringify(r));
  });
  await test('"per edge" on: edge sections appear, global section disappears – and all values are kept', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ look: { opacity: 70 } }));
    await page.locator('.sah-dialog').getByLabel('Set appearance per edge').check();
    await sleep(100);
    const r = await page.evaluate(() => {
      const ui = document.querySelector('.sah-dialog .sah-settings');
      return {
        perEdge: window.SmartAutoHide.settings.lookPerEdge,
        edgeShown: !ui.querySelector('.sah-zone[data-edge="left"] .sah-edge-look').hidden,
        globalHidden: ui.querySelector('.sah-global-look').hidden,
        leftStartsFromGlobal: window.SmartAutoHide.settings.zones.left.look.opacity === 70,
      };
    });
    assert(r.perEdge && r.edgeShown && r.globalHidden && r.leftStartsFromGlobal, JSON.stringify(r));
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { left: { look: { opacity: 40 } } } }));
    await page.locator('.sah-dialog').getByLabel('Set appearance per edge').uncheck();
    await page.locator('.sah-dialog').getByLabel('Set appearance per edge').check();
    const kept = await page.evaluate(() => [window.SmartAutoHide.settings.look.opacity, window.SmartAutoHide.settings.zones.left.look.opacity]);
    assert(kept[0] === 70 && kept[1] === 40, 'values lost: ' + kept);
  });
  await test('instant-open key: pick it as a keycap, then holding it opens without delay', async () => {
    await page.click('.sah-dialog .sah-key-row:has-text("Instant-open key") .sah-key[data-key="ctrl"]');
    const on = await page.evaluate(() => { const instantRow = () => [...document.querySelectorAll('.sah-dialog .sah-key-row')].find(r => r.textContent.includes('Instant-open key')); return [window.SmartAutoHide.settings.instantModifier,
      instantRow().querySelector('.sah-key[data-key="ctrl"]').getAttribute('aria-checked')]; });
    assert(on[0] === 'ctrl' && on[1] === 'true', JSON.stringify(on));
    await page.click('.sah-dialog .sah-close');
    await page.mouse.move(900, 450); await sleep(600);
    await page.keyboard.down('Control');
    await page.mouse.move(1, 450);
    await sleep(80);                                                // far below the 400 ms delay
    const open = await attr('data-sah-left');
    await page.keyboard.up('Control');
    assert(open === 'open', 'did not open instantly');
    await page.evaluate(() => window.SmartAutoHide.set({ instantModifier: 'none' }));
    await page.mouse.move(900, 450); await sleep(700);
    await page.evaluate(() => window.SmartAutoHide.openSettings());
  });
  await test('reset is red and needs a second click', async () => {
    const r = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.sah-dialog .sah-actions .sah-btn')].pop();
      const red = getComputedStyle(b).color;
      b.click();
      return { red, armedText: b.textContent, armed: b.classList.contains('sah-danger'), perEdge: window.SmartAutoHide.settings.lookPerEdge };
    });
    assert(r.red === 'rgb(229, 72, 77)' && r.armed && r.perEdge === true, 'first click must only arm: ' + JSON.stringify(r));
  });
  await test('per edge: blur and animation speed differ between edges', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ lookPerEdge: true, zones: { left: { look: { blur: 0 } }, top: { look: { animationMs: 500 } } } }));
    await sleep(150);                                               // relayout briefly disables transitions
    const f = await page.evaluate(() => ({
      left: getComputedStyle(document.querySelector('.sah-tile[data-sah-tile="left"]')).backdropFilter,
      top: getComputedStyle(document.querySelector('.sah-tile[data-sah-tile="top"]')).backdropFilter,
      topAnim: getComputedStyle(document.querySelector('.mainbar')).transitionDuration,
      leftAnim: getComputedStyle(document.querySelector('.tabbar-wrapper')).transitionDuration,
    }));
    assert(f.left === 'none' && /blur\(20px\)/.test(f.top), 'filters ' + JSON.stringify(f));
    assert(f.topAnim === '0.5s' && f.leftAnim === '0.16s', 'animation ' + JSON.stringify(f));
    await page.evaluate(() => window.SmartAutoHide.set({ lookPerEdge: false }));
    await page.click('.sah-dialog .sah-close');
    await sleep(100);
    assert(await page.evaluate(() => !document.querySelector('.sah-backdrop')), 'dialog still open');
  });
  await test('settings from 0.4 are migrated (global look from the top edge, per-edge values kept)', async () => {
    await sleep(400);                                               // let pending saves finish
    await page.evaluate(() => {
      const old = JSON.parse(localStorage.getItem('smartAutoHide.settings.v1'));
      delete old.look; delete old.lookPerEdge;
      for (const e of ['top', 'left', 'right', 'bottom']) delete old.zones[e].look;
      Object.assign(old.zones.top, { opacity: 55, blur: 7 });
      Object.assign(old.zones.left, { opacity: 30, blur: 0 });
      Object.assign(old, { tileGap: 3, tileRadius: 4, animationMs: 90 });
      localStorage.setItem('smartAutoHide.settings.v1', JSON.stringify(old));
    });
    const p2 = await ctx.newPage();
    await p2.goto(URL);
    await p2.waitForFunction(() => window.SmartAutoHide);
    const st = await p2.evaluate(() => window.SmartAutoHide.settings);
    await p2.close();
    const L = st.look, LL = st.zones.left.look;
    assert(!st.lookPerEdge && L.opacity === 55 && L.blur === 7 && L.gap === 3 && L.radius === 4 && L.animationMs === 90, 'global ' + JSON.stringify(L));
    assert(LL.opacity === 30 && LL.blur === 0 && LL.gap === 3, 'left ' + JSON.stringify(LL));
    await page.evaluate(() => window.SmartAutoHide.reset());
    await sleep(200);
  });
  await test('installer option: no section in Vivaldi\u2019s settings page', async () => {
    const p2 = await ctx.newPage();
    await p2.addInitScript(() => { window.SmartAutoHideConfig = { settingsPage: false }; });
    await p2.goto(URL);
    await p2.waitForFunction(() => window.SmartAutoHide);
    await p2.evaluate(() => window.openMockSettings());
    await sleep(600);
    const r = await p2.evaluate(() => ({ inline: !!document.querySelector('.sah-mode-inline'), page: window.SmartAutoHide.status().settingsPage }));
    await p2.close();
    assert(!r.inline && r.page === false, JSON.stringify(r));
  });

  console.log('Animation (0.6.0)');
  await test('bars and tile slide as ONE block (aligned mid-animation)', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ look: { animationMs: 2000 } }));
    await sleep(300);
    await page.mouse.move(800, 300); await sleep(300);
    await page.mouse.move(800, 1);
    await sleep(150 + 600);                                         // open delay + part of the animation
    const r = await page.evaluate(() => {
      const y = sel => document.querySelector(sel).getBoundingClientRect();
      const t = y('.sah-tile[data-sah-tile="top"]'), m = y('.mainbar'), b = y('.bookmark-bar');
      return { tileTop: t.top, mainTop: m.top, tileBottom: t.bottom, bookBottom: b.bottom };
    });
    assert(r.tileTop < 5, 'not mid-animation any more: ' + JSON.stringify(r) + JSON.stringify(await settings()).slice(0, 400));
    assert(Math.abs(r.tileTop - r.mainTop) < 0.5 && Math.abs(r.tileBottom - 1 - r.bookBottom) < 0.5, 'drifting apart: ' + JSON.stringify(r));
    await page.mouse.move(800, 600); await sleep(2800);
  });
  await test('the tile ignores Vivaldi\u2019s own styles (speed and colour stay ours)', async () => {
    await page.addStyleTag({ content: '#main > div, .inner > div { transition: transform 50ms linear; background: rgb(255, 0, 0); }' });
    await sleep(100);
    const r = await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.sah-tile[data-sah-tile="top"]'));
      return { dur: cs.transitionDuration, bg: cs.backgroundColor };
    });
    assert(r.dur === '2s' && r.bg !== 'rgb(255, 0, 0)', JSON.stringify(r));
    await page.evaluate(() => { const st = [...document.querySelectorAll('style')].pop(); st.remove(); });
  });
  await test('long animation + wide trigger zone: no open/close flicker while resting in the zone', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ look: { animationMs: 3000 }, zones: { top: { triggerSize: 40, openDelay: 60 } } }));
    await sleep(300);
    await page.mouse.move(800, 300); await sleep(300);
    const since = await page.evaluate(() => performance.now() / 1000);
    await page.mouse.move(800, 20);                                 // inside the 40 px zone, below the gap
    await sleep(800);
    const strip = await page.evaluate(() => document.querySelector('.sah-strip[data-edge="top"]').getBoundingClientRect().height);
    assert(strip === 40, 'strip shrank while the bar was still sliding in: ' + strip);
    await sleep(3200);
    const r = await page.evaluate(since => {
      const tr = JSON.parse(window.SmartAutoHide.report()).trace.filter(l => parseFloat(l) >= since);
      return { open: document.documentElement.getAttribute('data-sah-top'), closes: tr.filter(l => / top closed/.test(l)).length,
        opens: tr.filter(l => / top open /.test(l)).length,
        strip: document.querySelector('.sah-strip[data-edge="top"]').getBoundingClientRect().height };
    }, since);
    assert(r.open === 'open' && r.closes === 0 && r.opens === 1, 'flicker: ' + JSON.stringify(r));
    assert(r.strip === 6, 'strip should shrink to the gap after the animation: ' + r.strip);
    await page.evaluate(() => window.SmartAutoHide.set({ look: { animationMs: 160 }, zones: { top: { triggerSize: 3, openDelay: 150 } } }));
    await page.mouse.move(800, 600); await sleep(800);
  });

  await test('closing a tab with the middle mouse button keeps the tab bar open', async () => {
    await page.mouse.move(1, 450); await sleep(550);
    assert((await attr('data-sah-left')) === 'open', 'precondition');
    const b = await page.locator('#tab2').boundingBox();
    await page.mouse.move(b.x + 20, b.y + 8); await sleep(100);
    await page.mouse.click(b.x + 20, b.y + 8, { button: 'middle' });
    await sleep(900);                                               // the next page got the focus after 600 ms
    assert((await attr('data-sah-left')) === 'open', 'tab bar closed after closing a tab');
    await page.evaluate(() => { document.getElementById('tab2').style.visibility = ''; });
    await page.mouse.move(900, 450); await sleep(700);
  });
  await test('switching tabs (e.g. Ctrl+Tab) while the mouse rests on the tab bar keeps it open', async () => {
    await page.mouse.move(1, 450); await sleep(550);
    await page.mouse.move(120, 300); await sleep(2500);             // resting on the bar for a while
    await page.evaluate(() => { document.getElementById('page').blur(); document.getElementById('page').focus(); });
    await sleep(100);
    assert((await attr('data-sah-left')) === 'open', 'tab bar closed on tab switch');
  });
  await test('new tab: the address bar opens for typing and the tab bar closes', async () => {
    await page.click('#newtab');
    await sleep(100);
    assert((await attr('data-sah-top')) === 'open' && (await attr('data-sah-left')) === null,
      `top ${await attr('data-sah-top')}, left ${await attr('data-sah-left')}`);
    await page.keyboard.type('vivaldi.com');
    await page.evaluate(() => document.getElementById('page').focus());
    await page.mouse.move(900, 450); await sleep(700);
  });
  await test('address-bar suggestions appear ABOVE the bookmarks bar', async () => {
    await page.mouse.move(800, 1); await sleep(400);
    await page.click('#url');
    await page.evaluate(() => { document.getElementById('suggestions').hidden = false; });
    const r = await page.evaluate(() => {
      const bb = document.querySelector('.bookmark-bar').getBoundingClientRect();
      const el = document.elementFromPoint(400, bb.top + bb.height / 2);
      return el.id || el.className;
    });
    await page.evaluate(() => { document.getElementById('suggestions').hidden = true; document.getElementById('page').focus(); });
    assert(r === 'suggestions', 'covered by: ' + r);
    await page.mouse.move(800, 600); await sleep(700);
  });
  await test('a dialog taking the focus (e.g. "Leave site?") keeps the bar the mouse is on', async () => {
    await page.mouse.move(1, 450); await sleep(550);
    await page.mouse.move(120, 300); await sleep(200);              // on the tab bar
    const r = await page.evaluate(async () => {
      const real = document.hasFocus;
      document.hasFocus = () => false;                              // the dialog now has the focus
      window.dispatchEvent(new Event('blur'));
      await new Promise(res => setTimeout(res, 100));
      document.hasFocus = real;
      return document.documentElement.getAttribute('data-sah-left');
    });
    assert(r === 'open', 'tab bar closed when the dialog appeared');
  });
  await test('...while switching to another app with the mouse elsewhere still closes it', async () => {
    await page.mouse.move(700, 450); await sleep(50);               // mouse left the bar (close delay running)
    const r = await page.evaluate(async () => {
      const real = document.hasFocus;
      document.hasFocus = () => false;
      window.dispatchEvent(new Event('blur'));
      await new Promise(res => setTimeout(res, 50));
      document.hasFocus = real;
      return document.documentElement.getAttribute('data-sah-left');
    });
    assert(r === null, 'still open after the window lost focus');
    await sleep(500);
  });
  await test('...but a real click into the page still closes it', async () => {
    await page.mouse.move(1, 450); await sleep(550);
    await page.mouse.move(700, 450); await sleep(50);
    await page.evaluate(() => document.getElementById('page').blur());
    await page.evaluate(() => document.getElementById('page').focus());
    await sleep(50);
    assert((await attr('data-sah-left')) === null, 'still open after clicking into the page');
  });
  await test('a panel Vivaldi opens by itself (e.g. downloads) is shown for a moment', async () => {
    await page.evaluate(() => { document.querySelector('.panel-group').style.display = 'none'; });
    await sleep(500);                                               // panel closed, edge hidden
    assert((await attr('data-sah-right')) === null, 'precondition');
    await page.evaluate(() => { document.querySelector('.panel-group').style.display = ''; });   // download starts
    await sleep(300);
    assert((await attr('data-sah-right')) === 'open', 'panel was not shown');
    await sleep(2500);
    assert((await attr('data-sah-right')) === 'open', 'closed too early');
    await sleep(2500);
    assert((await attr('data-sah-right')) === null, 'did not close again');
  });
  await test('the page reaches the window edge where Vivaldi leaves a margin (auto-hidden edge)', async () => {
    const r = await page.evaluate(() => {
      const wv = document.getElementById('page').getBoundingClientRect();
      return { right: Math.round(innerWidth - wv.right), insets: window.SmartAutoHide.status().pageInsets };
    });
    assert(r.right === 0, 'gap at the right edge: ' + JSON.stringify(r));
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { right: { enabled: false } } }));
    const gap = await page.evaluate(() => Math.round(document.getElementById('webview-container').getBoundingClientRect().right - document.getElementById('page').getBoundingClientRect().right));
    assert(gap === 6, 'Vivaldi\u2019s margin should be back when the edge is not auto-hidden: ' + gap);
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { right: { enabled: true } } }));
  });

  console.log('Click-through edges (0.8.3)');
  const passing = () => page.evaluate(() => document.querySelector('.sah-strip[data-edge="right"]').classList.contains('sah-passthrough'));
  const hitAt = (x, y) => page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el.id || el.className; }, [x, y]);
  await test('click-through edge: a click does not open the bar, the zone steps aside for the page', async () => {
    await page.evaluate(() => {
      window.SmartAutoHide.set({ zones: { right: { clickThrough: true } } });
      window.__pageDowns = 0;
      document.getElementById('page').addEventListener('pointerdown', () => window.__pageDowns++);
    });
    assert((await hitAt(1597, 450)).includes('sah-strip'), 'precondition: strip on top');
    await page.mouse.move(1597, 450);
    await page.mouse.down(); await page.mouse.up();                 // "Clicking the edge …" is on, but overridden here
    await sleep(600);
    assert((await attr('data-sah-right')) === null, 'opened on click');
    assert(await passing(), 'strip did not step aside');
    assert((await hitAt(1597, 450)) === 'page', 'page not reachable: ' + await hitAt(1597, 450));
    await page.mouse.down(); await page.mouse.up();                 // the next click lands in the page (its scrollbar)
    assert((await page.evaluate(() => window.__pageDowns)) === 1, 'second click did not reach the page');
  });
  await test('...the zone is back at once when the mouse is clearly elsewhere', async () => {
    await page.mouse.move(800, 450, { steps: 3 });
    await sleep(50);
    assert(!(await passing()), 'still stepped aside');
  });
  await test('...resting the mouse still opens the bar', async () => {
    await page.mouse.move(1597, 450);
    await sleep(600);
    assert((await attr('data-sah-right')) === 'open', 'did not open on rest');
    await page.mouse.move(800, 450);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-right'), null, { timeout: 3000 });
    await sleep(500);
  });
  await test('...a wheel step unlocks it too; after the timeout it returns without opening under a resting mouse', async () => {
    await page.mouse.move(1597, 450);
    await page.mouse.wheel(0, 120);
    await sleep(100);
    assert(await passing(), 'wheel did not unlock');
    await sleep(4300);
    assert(!(await passing()), 'did not come back after the timeout');
    await page.evaluate(() => {                                      // what Chromium sends when the strip reappears under a resting mouse
      const st = document.querySelector('.sah-strip[data-edge="right"]');
      st.dispatchEvent(new PointerEvent('pointerenter', { clientX: 1597, clientY: 450 }));
      st.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 1597, clientY: 450 }));
    });
    await sleep(700);
    assert((await attr('data-sah-right')) === null, 'opened under a resting mouse');
    await page.mouse.move(1598, 451);                               // a real move: hovering works again
    await sleep(600);
    assert((await attr('data-sah-right')) === 'open', 'hover broken after the timeout');
    await page.mouse.move(800, 450);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-right'), null, { timeout: 3000 });
    await sleep(500);
  });
  await test('...dragging into the zone with a button held (scrollbar thumb, text selection) does not open', async () => {
    await page.mouse.move(1500, 450);
    await page.mouse.down();
    await page.mouse.move(1597, 300, { steps: 4 });
    await sleep(700);
    const opened = await attr('data-sah-right');
    await page.mouse.up();
    await page.mouse.move(800, 450, { steps: 3 });
    assert(opened === null, 'opened while dragging');
    await sleep(300);
  });
  await test('...right-click belongs to the page there (no settings dialog)', async () => {
    await page.mouse.click(1597, 450, { button: 'right' });
    await sleep(100);
    assert(!(await page.evaluate(() => !!document.querySelector('.sah-dialog'))), 'settings dialog opened');
    assert(await passing(), 'did not step aside');
    await page.mouse.move(800, 450, { steps: 3 });
  });
  await test('...the per-edge option is in the settings and says it overrides the click option', async () => {
    const r = await page.evaluate(() => {
      window.SmartAutoHide.openSettings();
      const card = document.querySelector('.sah-dialog .sah-zone[data-edge="right"]');
      const out = { label: card.textContent.includes('Click-through'), override: card.textContent.includes('Overrides “Clicking the edge'),
        checked: [...card.querySelectorAll('.sah-check')].some(r => r.textContent.includes('Click-through') && r.querySelector('input').checked),
        leftOff: ![...document.querySelectorAll('.sah-dialog .sah-zone[data-edge="left"] .sah-check')].some(r => r.textContent.includes('Click-through') && r.querySelector('input').checked),
        summary: card.querySelector('summary').textContent.includes('click-through') };
      document.querySelector('.sah-dialog .sah-close').click();
      return out;
    });
    assert(r.label && r.override && r.checked && r.leftOff && r.summary, JSON.stringify(r));
  });
  await test('...switched off: clicking the edge opens immediately again', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { right: { clickThrough: false } } }));
    await sleep(100);
    await page.mouse.move(1597, 450);
    await page.mouse.down(); await page.mouse.up();
    await sleep(30);
    assert((await attr('data-sah-right')) === 'open', 'did not open on click');
    await page.mouse.move(800, 450);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-right'), null, { timeout: 3000 });
    await sleep(500);
  });

  console.log('All platforms & forum requests (0.8.0)');
  await test('normal window: entering from outside right next to an edge counts as touching it', async () => {
    await page.evaluate(() => document.getElementById('browser').classList.remove('maximized'));
    await sleep(200);
    await page.mouse.move(1590, 450); await sleep(50);              // real pointer near the right edge
    await page.evaluate(() => document.getElementById('page').dispatchEvent(
      new PointerEvent('pointerover', { bubbles: true, clientX: 1590, clientY: 450, relatedTarget: null })));
    await sleep(600);
    assert((await attr('data-sah-right')) === 'open', 'did not open after entering at the edge');
    await page.mouse.move(800, 450);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-right'), null, { timeout: 3000 });
    await sleep(300);
  });
  await test('...but entering and moving on inward (e.g. from another monitor) does not open', async () => {
    await page.mouse.move(1590, 450); await sleep(50);
    await page.evaluate(() => document.getElementById('page').dispatchEvent(
      new PointerEvent('pointerover', { bubbles: true, clientX: 1590, clientY: 450, relatedTarget: null })));
    await page.mouse.move(1400, 450, { steps: 3 });
    await sleep(700);
    assert((await attr('data-sah-right')) === null, 'opened although the mouse moved on');
    await page.evaluate(() => document.getElementById('browser').classList.add('maximized'));
    await sleep(200);
  });
  await test('forum request: open ONLY while the key is held', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ instantModifier: 'ctrl', requireModifier: true }));
    await page.mouse.move(900, 450); await sleep(300);
    await page.mouse.move(1, 450); await sleep(700);
    assert((await attr('data-sah-left')) === null, 'opened without the key');
    await page.mouse.move(300, 450); await sleep(200);
    await page.keyboard.down('Control');
    await page.mouse.move(1, 450); await sleep(80);
    const open = await attr('data-sah-left');
    await page.keyboard.up('Control');
    assert(open === 'open', 'did not open with the key');
    await page.evaluate(() => window.SmartAutoHide.set({ instantModifier: 'none', requireModifier: false }));
    await page.mouse.move(900, 450); await sleep(700);
  });
  await test('Windows: no Command/Super key offered; macOS: Command offered with Mac key names', async () => {
    const win = await page.evaluate(() => { window.SmartAutoHide.openSettings();
      const row = [...document.querySelectorAll('.sah-dialog .sah-key-row')].find(r => r.textContent.includes('Instant-open key'));
      const r = [...row.querySelectorAll('.sah-key')].map(k => k.textContent);
      document.querySelector('.sah-dialog .sah-close').click(); return r; });
    assert(win.join() === 'None,Ctrl,Alt,Shift', 'windows keys ' + win);
    const p2 = await ctx.newPage();
    await p2.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
      const b = document.getElementById('browser'); b.classList.remove('win'); b.classList.add('mac'); }));
    await p2.goto(URL);
    await p2.waitForFunction(() => window.SmartAutoHide);
    await p2.waitForTimeout(500);                                   // first relayout picks up the platform
    const mac = await p2.evaluate(() => { window.SmartAutoHide.openSettings();
      return { keys: [...document.querySelectorAll('.sah-dialog .sah-key-row .sah-key')].map(k => k.textContent), platform: window.SmartAutoHide.status().platform }; });
    await p2.close();
    assert(mac.platform === 'mac' && mac.keys.includes('\u2318 Command') && mac.keys.includes('\u2325 Option'), JSON.stringify(mac));
  });
  await test('macOS (not fullscreen, option on): pushing into the menu bar opens the top bar', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ openOnEdgeExit: true }));
    await page.evaluate(() => { const b = document.getElementById('browser'); b.classList.replace('win', 'mac'); });
    await page.evaluate(() => window.SmartAutoHide.rescan());
    await page.mouse.move(800, 300); await sleep(300);
    await page.mouse.move(800, 1);
    await exitAt('.sah-strip[data-edge="top"]', 800, -2);           // into the menu bar (outside the window)
    await sleep(400);
    const r = { open: await attr('data-sah-top'), why: (await status()).edges.top.staysOpenBecause };
    assert(r.open === 'open' && r.why === 'hold:frame-edge', JSON.stringify(r));
    await page.mouse.move(800, 30); await sleep(600);
    assert((await attr('data-sah-top')) === 'open', 'closed when coming back down onto the bar');
    await page.mouse.move(800, 600); await sleep(700);
    await page.evaluate(() => { const b = document.getElementById('browser'); b.classList.replace('mac', 'win'); });
    await page.evaluate(() => window.SmartAutoHide.set({ openOnEdgeExit: false }));
  });

  console.log('Overlapping trigger zones & macOS window buttons (0.8.4)');
  const topAt = (x, y) => page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el.classList.contains('sah-strip') ? el.dataset.edge : (el.closest('[data-sah-zone]') || el).getAttribute('data-sah-zone') || el.id || el.className; }, [x, y]);
  await test('corner: the edge with the shorter "Show after" wins by default', async () => {
    assert((await topAt(2, 2)) === 'top', 'top (150 ms) should beat left (400 ms): ' + await topAt(2, 2));
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { left: { openDelay: 100 } } }));
    assert((await topAt(2, 2)) === 'left', 'left (100 ms) should win now: ' + await topAt(2, 2));
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { left: { openDelay: 400 } } }));
  });
  await test('corner: own order when "choose myself" is on', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ customPriority: true, priority: ['left', 'top', 'right', 'bottom'] }));
    assert((await topAt(2, 2)) === 'left', 'left first in own order: ' + await topAt(2, 2));
    assert((await topAt(1597, 1)) === 'top', 'top before right: ' + await topAt(1597, 1));
    await page.evaluate(() => window.SmartAutoHide.set({ customPriority: false, priority: ['top', 'right', 'left', 'bottom'] }));
  });
  await test('an open top bar is not covered by a wide side zone (no flip-flopping)', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { left: { triggerSize: 30 }, right: { triggerSize: 30 } } }));
    await page.mouse.move(800, 1);
    await sleep(400);
    assert((await attr('data-sah-top')) === 'open', 'precondition: top open');
    const tile = await rect('.sah-tile[data-sah-tile="top"]');
    assert((await topAt(20, 30)) !== 'left', 'left zone still covers the top bar');
    await page.mouse.move(20, 30, { steps: 5 });                    // a button at the left end of the address bar
    await page.mouse.move(1580, 30, { steps: 5 });                  // … and at the right end
    await sleep(900);
    const r = { top: await attr('data-sah-top'), left: await attr('data-sah-left'), right: await attr('data-sah-right') };
    assert(r.top === 'open' && r.left === null && r.right === null, JSON.stringify(r));
    const clip = await page.evaluate(() => document.querySelector('.sah-strip[data-edge="left"]').style.top);
    assert(clip === `${Math.ceil(tile.b)}px`, `left zone should start below the tile (${tile.b}): ${clip}`);
    await page.mouse.move(10, 600);                                 // below the tile the left zone still works
    await sleep(900);                                               // 400 ms + 300 ms hand-over
    assert((await attr('data-sah-left')) === 'open', 'left zone below the top bar broken');
    await page.mouse.move(800, 450);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-left'), null, { timeout: 3000 });
    await sleep(500);
  });
  await test('video bug: a gap between two bars of the open tile belongs to the toolbar, not the page', async () => {
    await page.mouse.move(800, 1);
    await sleep(400);
    const r = await page.evaluate(() => {
      const t = document.querySelector('.sah-tile[data-sah-tile="top"]').getBoundingClientRect();
      const bb = document.querySelector('.bookmark-bar').getBoundingClientRect();
      const y = Math.floor((bb.bottom + t.bottom) / 2);             // tile area below the last bar: no bar there
      const el = document.elementFromPoint(400, y);
      return { y, hit: el.className };
    });
    assert(r.hit.includes('sah-tile'), 'the page shows through the tile: ' + JSON.stringify(r));
    await page.mouse.move(400, r.y, { steps: 3 });
    await sleep(800);
    assert((await attr('data-sah-top')) === 'open', 'top closed while the mouse was on its tile');
  });
  await test('video bug: coming back from the page onto the open top bar does not arm a side edge', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { left: { triggerSize: 30 } } }));
    await page.mouse.move(15, 20);                                  // on the open top bar, inside the left reach
    await page.evaluate(() => document.querySelector('.mainbar').dispatchEvent(       // as Vivaldi reports it: no relatedTarget
      new PointerEvent('pointerover', { bubbles: true, clientX: 15, clientY: 20, relatedTarget: null })));
    await sleep(900);
    const r = { top: await attr('data-sah-top'), left: await attr('data-sah-left'), armed: (await status()).edges.left.state };
    assert(r.top === 'open' && r.left === null && r.armed !== 'armed', JSON.stringify(r));
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { left: { triggerSize: 6 } } }));
    await page.mouse.move(800, 450);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-top'), null, { timeout: 3000 });
    await sleep(500);
  });
  await test('an open side bar is not covered by a tall top zone; zones are whole again when closed', async () => {
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { left: { triggerSize: 6 }, right: { triggerSize: 6 }, top: { triggerSize: 20 } } }));
    await page.mouse.move(1, 450);
    await sleep(600);
    assert((await attr('data-sah-left')) === 'open', 'precondition: left open');
    await page.mouse.move(100, 10, { steps: 5 });                   // top of the tab bar
    await sleep(700);
    assert((await attr('data-sah-left')) === 'open' && (await attr('data-sah-top')) === null, 'top zone took over the tab bar');
    await page.mouse.move(800, 450);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-left'), null, { timeout: 3000 });
    const styles = await page.evaluate(() => [...document.querySelectorAll('.sah-strip')].map(s => s.style.top + s.style.left + s.style.bottom + s.style.right).join(''));
    assert(styles === '', 'strips still shortened: ' + styles);
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { top: { triggerSize: 3 } } }));
    await sleep(300);
  });
  await test('settings: automatic order is shown read-only, own order can be changed with the arrows', async () => {
    const r = await page.evaluate(() => {
      window.SmartAutoHide.openSettings();
      const list = () => [...document.querySelectorAll('.sah-dialog .sah-priority li')].map(li => li.dataset.edge).join(',');
      const auto = list();
      const autoDisabled = [...document.querySelectorAll('.sah-dialog .sah-priority .sah-arrow')].every(b => b.disabled);
      const cb = [...document.querySelectorAll('.sah-dialog .sah-check')].find(r => r.textContent.includes('which edge wins')).querySelector('input');
      cb.click();
      const own = list();
      document.querySelector('.sah-dialog .sah-priority li[data-edge="left"] [data-move="left:-1"]').click();
      const moved = list();
      const stored = window.SmartAutoHide.settings.priority.join(',');
      document.querySelector('.sah-dialog .sah-close').click();
      return { auto, autoDisabled, own, moved, stored };
    });
    assert(r.auto === 'top,bottom,left,right' && r.autoDisabled, 'automatic: ' + JSON.stringify(r));
    assert(r.own === 'top,right,left,bottom' && r.moved === 'top,left,right,bottom' && r.stored === r.moved, 'own: ' + JSON.stringify(r));
    await page.evaluate(() => window.SmartAutoHide.set({ customPriority: false, priority: ['top', 'right', 'left', 'bottom'] }));
  });
  const lastButtons = () => page.evaluate(() => window.__controlButtons[window.__controlButtons.length - 1]);
  await test('Windows: the macOS window-button switch is never touched', async () => {
    const before = await page.evaluate(() => window.__controlButtons.length);
    assert((await lastButtons()) === '1:mediumPadding', 'left hidden by an earlier macOS test: ' + await lastButtons());
    await page.mouse.move(800, 1); await sleep(400);                // top opens and closes again
    await page.mouse.move(800, 600);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-top'), null, { timeout: 3000 });
    const calls = await page.evaluate(n => window.__controlButtons.slice(n).join(), before);
    assert(calls === '', 'called on Windows: ' + calls);
    assert(!(await page.evaluate(() => { window.SmartAutoHide.openSettings(); const v = !document.querySelector('.sah-dialog .sah-mac-only').hidden; document.querySelector('.sah-dialog .sah-close').click(); return v; })), 'mac option shown on Windows');
  });
  await test('macOS: window buttons hide with the top bar and line up like Vivaldi’s own auto-hide', async () => {
    await page.evaluate(() => { document.getElementById('browser').classList.replace('win', 'mac'); window.SmartAutoHide.rescan(); });
    await sleep(100);
    assert((await lastButtons()) === '1:hidden', 'not hidden: ' + await lastButtons());
    await page.evaluate(() => vivaldi.windowPrivate.setControlButtonsPosition(1, 'heavyPadding'));   // Vivaldi re-lays out (normal layout)
    assert((await lastButtons()) === '1:hidden', 'Vivaldi’s own call showed them again');
    await page.mouse.move(800, 1);
    await sleep(400);
    // Automatic: the floating top bar gets the preset of Vivaldi's own auto-hide, not the normal-layout one.
    assert((await attr('data-sah-top')) === 'open' && (await lastButtons()) === '1:autohideHeavyPadding', 'not back with the top bar: ' + await lastButtons());
    await page.mouse.move(800, 600);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-top'), null, { timeout: 3000 });
    assert((await lastButtons()) === '1:hidden', 'not hidden again');
    await page.evaluate(() => window.SmartAutoHide.set({ hideMacButtons: false }));
    assert((await lastButtons()) === '1:autohideHeavyPadding', 'option off: not shown');
    await page.evaluate(() => window.SmartAutoHide.set({ hideMacButtons: true }));
    assert((await lastButtons()) === '1:hidden', 'option on again: not hidden');
    // Own position: changing it previews the top bar with the buttons there.
    await page.evaluate(() => {
      window.SmartAutoHide.openSettings();
      const sel = document.querySelector('.sah-dialog .sah-macpos');
      sel.value = 'mediumPadding';
      sel.dispatchEvent(new Event('change'));
      document.querySelector('.sah-dialog .sah-close').click();
    });
    await sleep(300);                                               // buttons follow once the bar has slid in
    assert((await attr('data-sah-top')) === 'open', 'no preview of the top bar');
    assert((await lastButtons()) === '1:mediumPadding', 'chosen position not applied: ' + await lastButtons());
    await page.evaluate(() => vivaldi.windowPrivate.setControlButtonsPosition(1, 'lightPadding'));
    assert((await lastButtons()) === '1:mediumPadding', 'Vivaldi’s call overrode the chosen position');
    await page.evaluate(() => vivaldi.windowPrivate.setControlButtonsPosition(1, 'hidden'));         // Vivaldi hides them itself
    assert((await lastButtons()) === '1:hidden', 'Vivaldi’s own hiding was overridden');
    await page.evaluate(() => window.SmartAutoHide.set({ hideMacButtons: false }));             // a state change of ours …
    assert((await lastButtons()) === '1:hidden', '… brought back buttons Vivaldi had hidden: ' + await lastButtons());
    await page.evaluate(() => window.SmartAutoHide.set({ hideMacButtons: true }));
    await page.evaluate(() => vivaldi.windowPrivate.setControlButtonsPosition(1, 'heavyPadding'));
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-top'), null, { timeout: 8000 });
    assert((await lastButtons()) === '1:hidden', 'not hidden after the preview');
    await page.evaluate(() => window.SmartAutoHide.set({ macButtonsPosition: 'auto' }));
    // Learning: what Vivaldi uses while ITS auto-hide is on becomes "automatic".
    await page.evaluate(() => { const b = document.getElementById('browser'); b.classList.remove('auto-hide-off'); b.classList.add('auto-hide-on'); });
    await sleep(100);
    await page.evaluate(() => vivaldi.windowPrivate.setControlButtonsPosition(1, 'lightPadding'));
    assert((await lastButtons()) === '1:lightPadding', 'mod paused: Vivaldi must have its way');
    await page.evaluate(() => { const b = document.getElementById('browser'); b.classList.remove('auto-hide-on'); b.classList.add('auto-hide-off'); });
    await page.evaluate(() => vivaldi.windowPrivate.setControlButtonsPosition(1, 'heavyPadding'));
    await sleep(300);
    await page.mouse.move(800, 300); await page.mouse.move(800, 1);
    await sleep(400);
    assert((await attr('data-sah-top')) === 'open' && (await lastButtons()) === '1:lightPadding', 'learned preset not used: ' + await lastButtons());
    await page.mouse.move(800, 600);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-top'), null, { timeout: 3000 });
    await page.evaluate(() => localStorage.removeItem('smartAutoHide.macButtonsAutoHide.v1'));
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { top: { enabled: false } } }));
    assert((await lastButtons()) === '1:heavyPadding', 'top edge not auto-hidden: Vivaldi’s normal position');
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { top: { enabled: true } } }));
    await page.evaluate(() => { document.getElementById('browser').classList.replace('mac', 'win'); window.SmartAutoHide.rescan(); });
    await sleep(100);
    assert((await lastButtons()) === '1:heavyPadding', 'back on Windows: not restored');
  });

  await test('macOS: window buttons appear when the top bar has slid in, and vanish as it starts sliding out', async () => {
    await page.evaluate(() => { document.getElementById('browser').classList.replace('win', 'mac'); window.BetterAutoHide.set({ look: { animationMs: 500 } }); });
    await page.evaluate(() => window.BetterAutoHide.rescan());
    await sleep(200);
    assert((await lastButtons()) === '1:hidden', 'precondition: hidden');
    await page.mouse.move(800, 1);
    await page.waitForFunction(() => document.documentElement.getAttribute('data-sah-top') === 'open', null, { timeout: 2000 });
    await sleep(200);                                               // bar still sliding (500 ms)
    assert((await lastButtons()) === '1:hidden', 'buttons appeared before the bar arrived');
    await sleep(450);
    assert((await lastButtons()) === '1:autohideHeavyPadding', 'buttons did not appear after the slide-in: ' + await lastButtons());
    await page.mouse.move(800, 600);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-top'), null, { timeout: 3000 });
    assert((await lastButtons()) === '1:hidden', 'not hidden at once when closing');
    await page.mouse.move(800, 1);                                  // open and leave again before the slide-in ends
    await page.waitForFunction(() => document.documentElement.getAttribute('data-sah-top') === 'open', null, { timeout: 2000 });
    await page.evaluate(() => window.BetterAutoHide.set({ zones: { top: { closeDelay: 0 } } }));
    await page.mouse.move(800, 600);
    await sleep(700);
    assert((await lastButtons()) === '1:hidden', 'buttons popped up after the bar had already closed');
    await page.evaluate(() => {
      window.BetterAutoHide.set({ look: { animationMs: 160 }, zones: { top: { closeDelay: 350 } } });
      document.getElementById('browser').classList.replace('mac', 'win');
      window.BetterAutoHide.rescan();
    });
    await sleep(300);
  });

  await test('macOS: buttons shown behind the mod’s back are hidden again (page click, safety net, odd window ids)', async () => {
    await page.evaluate(() => { document.getElementById('browser').classList.replace('win', 'mac'); window.BetterAutoHide.rescan(); });
    await sleep(200);
    assert((await lastButtons()) === '1:hidden', 'precondition: hidden');
    await page.evaluate(() => window.__rawSetCBP(1, 'heavyPadding'));   // bypasses the wrapper
    await page.evaluate(() => document.getElementById('page').focus()); // a click into the web page
    await sleep(400);
    assert((await lastButtons()) === '1:hidden', 'not hidden again after the page got focus: ' + await lastButtons());
    await sleep(700);                                               // let the page-focus re-hides finish
    await page.evaluate(() => window.__rawSetCBP(1, 'heavyPadding'));
    await sleep(2300);
    assert((await lastButtons()) === '1:hidden', 'safety net did not hide them: ' + await lastButtons());
    await page.evaluate(() => vivaldi.windowPrivate.setControlButtonsPosition('1', 'heavyPadding'));   // id as a string
    assert((await lastButtons()) === '1:hidden', 'a call with the id as a string slipped through');
    const rep = await page.evaluate(() => JSON.parse(window.BetterAutoHide.report()).macButtons);
    assert(rep.vivaldiCalls.length > 0 && rep.reasserts > 0, JSON.stringify(rep));
    await page.mouse.move(800, 1);                                  // shown with the bar: no re-hiding while open
    await page.waitForFunction(() => document.documentElement.getAttribute('data-sah-top') === 'open', null, { timeout: 2000 });
    await sleep(2500);
    assert((await lastButtons()) === '1:autohideHeavyPadding', 'safety net hid them while the top bar is open: ' + await lastButtons());
    await page.mouse.move(800, 600);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-top'), null, { timeout: 3000 });
    await page.evaluate(() => { document.getElementById('browser').classList.replace('mac', 'win'); window.BetterAutoHide.rescan(); });
    await sleep(300);
  });

  await test('macOS: a click into a web page (Vivaldi’s onWebviewClickCheck) re-hides the buttons at once', async () => {
    await page.evaluate(() => { document.getElementById('browser').classList.replace('win', 'mac'); window.BetterAutoHide.rescan(); });
    await sleep(1000);
    await page.evaluate(() => { window.__rawSetCBP(1, 'heavyPadding'); window.__fireWebviewClick(true, 700, 500); });
    const immediately = await lastButtons();
    await page.evaluate(() => window.__fireWebviewClick(false, 700, 500));
    await sleep(100);
    const later = await lastButtons();
    await page.evaluate(() => { document.getElementById('browser').classList.replace('mac', 'win'); window.BetterAutoHide.rescan(); });
    await sleep(300);
    assert(immediately === '1:hidden' && later === '1:hidden', `immediately=${immediately} later=${later}`);
  });

  console.log('Ignore key (0.8.8)');
  await test('global ignore key: holding it, the trigger zones ignore the mouse (resting and clicking)', async () => {
    await page.evaluate(() => window.BetterAutoHide.set({ ignoreModifier: 'shift' }));
    await page.keyboard.down('Shift');
    await page.mouse.move(1, 450, { steps: 3 });
    await sleep(700);
    const rested = await attr('data-sah-left');
    await page.mouse.down(); await page.mouse.up();
    await sleep(100);
    const clicked = await attr('data-sah-left');
    await page.keyboard.up('Shift');
    await page.mouse.move(800, 450, { steps: 2 });
    assert(rested === null && clicked === null, `opened while ignoring: rested=${rested} clicked=${clicked}`);
    await page.mouse.move(1, 450, { steps: 2 });                    // without the key: as usual
    await sleep(600);
    assert((await attr('data-sah-left')) === 'open', 'without the key the edge must work');
    await page.mouse.move(800, 450);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-left'), null, { timeout: 3000 });
    await sleep(500);
  });
  await test('...pressing it while an edge counts down cancels it', async () => {
    await page.mouse.move(1, 450, { steps: 2 });
    await sleep(100);
    assert((await status()).edges.left.state === 'armed', 'precondition: armed');
    await page.keyboard.down('Shift');
    await page.mouse.move(2, 460);
    await sleep(600);
    const r = { state: (await status()).edges.left.state, open: await attr('data-sah-left') };
    await page.keyboard.up('Shift');
    await page.mouse.move(800, 450, { steps: 2 });
    assert(r.state !== 'armed' && r.open === null, JSON.stringify(r));
    await sleep(300);
  });
  await test('...wins over the instant-open key and shows a warning when both are the same', async () => {
    await page.evaluate(() => window.BetterAutoHide.set({ instantModifier: 'shift' }));
    await page.keyboard.down('Shift');
    await page.mouse.move(1, 450, { steps: 2 });
    await sleep(200);
    const open = await attr('data-sah-left');
    await page.keyboard.up('Shift');
    await page.mouse.move(800, 450, { steps: 2 });
    const warn = await page.evaluate(() => { window.BetterAutoHide.openSettings(); const w = [...document.querySelectorAll('.sah-dialog .sah-ignore-global .sah-warn')].some(n => !n.hidden && n.offsetParent); document.querySelector('.sah-dialog .sah-close').click(); return w; });
    await page.evaluate(() => window.BetterAutoHide.set({ instantModifier: 'none' }));
    assert(open === null && warn, `open=${open} warning=${warn}`);
    await sleep(300);
  });
  await test('ignore key held: the trigger zones step out of the way, clicks reach what is behind them', async () => {
    await page.evaluate(() => { window.__pageDowns = 0; });
    await page.keyboard.down('Shift');
    await sleep(50);
    const r = await page.evaluate(() => ({ hit: document.elementFromPoint(1597, 450).id, cls: document.querySelector('.sah-strip[data-edge="right"]').className }));
    await page.mouse.click(1597, 450);                              // e.g. the page's scrollbar
    const downs = await page.evaluate(() => window.__pageDowns);
    await page.keyboard.up('Shift');
    await sleep(50);
    const back = await page.evaluate(() => document.elementFromPoint(1597, 450).className);
    await page.mouse.move(800, 450, { steps: 2 });
    assert(r.hit === 'page' && r.cls.includes('sah-ignored') && downs === 1 && back.includes('sah-strip'), JSON.stringify({ r, downs, back }));
    await sleep(300);
  });
  await test('...dragging a scrollbar behind it: letting go of the key mid-drag keeps the zone away until the mouse button is up', async () => {
    await page.evaluate(() => window.__fireKey(true, 16));         // Shift pressed while the page has focus (Vivaldi reports it)
    await sleep(50);
    await page.evaluate(() => window.__fireWebviewClick(true, 1597, 450));   // mouse down on the scrollbar …
    await page.evaluate(() => window.__fireKey(false, 16));        // … key released while still dragging
    await sleep(400);
    const during = await page.evaluate(() => document.querySelector('.sah-strip[data-edge="right"]').classList.contains('sah-ignored'));
    await page.evaluate(() => window.__fireWebviewClick(false, 1597, 600));  // mouse button up
    await sleep(50);
    const after = await page.evaluate(() => document.querySelector('.sah-strip[data-edge="right"]').classList.contains('sah-ignored'));
    await page.evaluate(() => {                                    // the zone reappears under the resting mouse
      const st = document.querySelector('.sah-strip[data-edge="right"]');
      st.dispatchEvent(new PointerEvent('pointerenter', { clientX: 1597, clientY: 600 }));
      st.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 1597, clientY: 600 }));
    });
    await sleep(700);
    const opened = await attr('data-sah-right');
    assert(during && !after && opened === null, JSON.stringify({ during, after, opened }));
  });
  await test('...release delay: the zones stay away a while after letting go, then return (a resting mouse opens nothing)', async () => {
    await page.evaluate(() => window.BetterAutoHide.set({ ignoreReleaseMs: 800 }));
    await page.keyboard.down('Shift');
    await page.mouse.move(1, 450, { steps: 3 });
    await sleep(450);                                               // held longer than a shortcut
    await page.keyboard.up('Shift');
    await page.mouse.move(2, 455);
    await sleep(500);
    const during = { away: await page.evaluate(() => document.querySelector('.sah-strip[data-edge="left"]').classList.contains('sah-ignored')), open: await attr('data-sah-left') };
    await sleep(900);
    const back = { away: await page.evaluate(() => document.querySelector('.sah-strip[data-edge="left"]').classList.contains('sah-ignored')), open: await attr('data-sah-left') };
    await page.mouse.move(3, 460);                                  // moving: the edge works again
    await sleep(600);
    const moved = await attr('data-sah-left');
    await page.mouse.move(800, 450);
    assert(during.away && during.open === null && !back.away && back.open === null && moved === 'open', JSON.stringify({ during, back, moved }));
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-left'), null, { timeout: 3000 });
    const ui = await page.evaluate(() => {
      window.BetterAutoHide.openSettings();
      const rows = [...document.querySelectorAll('.sah-dialog .sah-ignore-global .sah-ignore-release')].filter(r => !r.hidden).length;
      document.querySelector('.sah-dialog .sah-close').click();
      return rows;
    });
    assert(ui === 1, 'release-delay slider missing under the global key');
  });
  await test('...a quick shortcut with the key (reported by Vivaldi from the page) starts no release delay', async () => {
    await page.evaluate(() => { window.__fireKey(true, 16); window.__fireKey(false, 16); });
    await sleep(50);
    const away = await page.evaluate(() => document.querySelector('.sah-strip[data-edge="left"]').classList.contains('sah-ignored'));
    assert(!away, 'edges dead after a shortcut');
  });
  await test('overlapping keys: both held, or the instant key during the release delay \u2192 ignoring wins', async () => {
    await page.evaluate(() => window.BetterAutoHide.set({ ignoreModifier: 'shift', ignoreReleaseMs: 800, instantModifier: 'ctrl' }));
    await page.keyboard.down('Shift'); await page.keyboard.down('Control');
    await page.mouse.move(1, 450, { steps: 3 });
    await sleep(500);
    const both = await attr('data-sah-left');
    await page.keyboard.up('Shift');                                // Ctrl still held, release delay running
    await page.mouse.move(2, 455);
    await sleep(300);
    const delay = await attr('data-sah-left');
    await page.keyboard.up('Control');
    await page.mouse.move(800, 450, { steps: 2 });
    assert(both === null && delay === null, `both=${both} during-delay=${delay}`);
    await sleep(1000);
  });
  await test('overlapping keys: the ignore key in a shortcut away from the edges starts no release delay', async () => {
    await page.mouse.move(800, 450);
    await page.keyboard.down('Shift'); await page.mouse.move(810, 455); await page.keyboard.up('Shift');   // e.g. Shift+click in a page
    await page.mouse.move(800, 450);
    await page.mouse.move(1, 450, { steps: 2 });
    await sleep(600);
    const open = await attr('data-sah-left');
    await page.mouse.move(800, 450);
    assert(open === 'open', 'the edge was dead after using the key elsewhere');
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-left'), null, { timeout: 3000 });
  });
  await test('overlapping keys: warnings for the same key (stronger with "ONLY while held") and for Alt', async () => {
    const r = await page.evaluate(() => {
      const read = () => { window.BetterAutoHide.openSettings(); const g = document.querySelector('.sah-dialog .sah-ignore-global');
        const c = g.querySelector('.sah-ignore-conflict'), a = g.querySelector('.sah-ignore-alt');
        const out = { conflict: c.hidden ? '' : c.textContent, alt: !a.hidden }; document.querySelector('.sah-dialog .sah-close').click(); return out; };
      window.BetterAutoHide.set({ instantModifier: 'shift' }); const same = read();
      window.BetterAutoHide.set({ requireModifier: true }); const only = read();
      window.BetterAutoHide.set({ requireModifier: false, instantModifier: 'none', ignoreModifier: 'alt' }); const alt = read();
      window.BetterAutoHide.set({ ignoreModifier: 'shift' }); const none = read();
      return { same, only, alt, none };
    });
    assert(r.same.conflict.includes('ignoring wins') && r.only.conflict.includes('at all') && r.alt.alt && !r.none.alt && !r.none.conflict, JSON.stringify(r));
    await page.evaluate(() => window.BetterAutoHide.set({ ignoreReleaseMs: 0 }));
  });
  await test('per edge: the key moves into the edge cards and applies to that edge only', async () => {
    const ui = await page.evaluate(() => {
      window.BetterAutoHide.openSettings();
      const d = document.querySelector('.sah-dialog');
      const cb = [...d.querySelectorAll('.sah-check')].find(r => r.textContent.includes('ignore key per edge')).querySelector('input');
      cb.click();
      const r = { globalHidden: d.querySelector('.sah-ignore-global').hidden,
        cards: [...d.querySelectorAll('.sah-zone .sah-edge-ignore')].filter(n => !n.hidden).length,
        copied: ['top', 'right', 'left', 'bottom'].every(e => window.BetterAutoHide.settings.zones[e].ignoreModifier === 'shift'),
        releaseRows: [...d.querySelectorAll('.sah-zone .sah-edge-ignore .sah-ignore-release')].filter(n => !n.hidden).length };
      d.querySelector('.sah-zone[data-edge="right"] .sah-edge-ignore .sah-key[data-key="none"]').click();
      d.querySelector('.sah-close').click();
      return r;
    });
    assert(ui.globalHidden && ui.cards === 4 && ui.copied && ui.releaseRows === 4, JSON.stringify(ui));
    await page.keyboard.down('Shift');
    await page.mouse.move(1, 450, { steps: 2 });
    await sleep(600);
    const left = await attr('data-sah-left');
    await page.mouse.move(800, 450, { steps: 2 });
    await page.mouse.move(1598, 450, { steps: 2 });
    await sleep(700);
    const right = await attr('data-sah-right');
    await page.keyboard.up('Shift');
    await page.mouse.move(800, 450);
    assert(left === null && right === 'open', `left=${left} right=${right}`);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-right'), null, { timeout: 3000 });
    await page.evaluate(() => window.BetterAutoHide.set({ ignorePerEdge: false, ignoreModifier: 'none',
      zones: { top: { ignoreModifier: 'none' }, left: { ignoreModifier: 'none' }, right: { ignoreModifier: 'none' }, bottom: { ignoreModifier: 'none' } } }));
    await sleep(500);
  });

  console.log('Sync & backup (0.8.4)');
  await test('export / import: a JSON file without the per-device switches; junk is refused', async () => {
    const r = await page.evaluate(() => {
      const json = window.SmartAutoHide.exportSettings();
      const data = JSON.parse(json);
      data.settings.zones.left.openDelay = 999;
      data.settings.debug = true;                                   // must not be imported
      window.SmartAutoHide.importSettings(JSON.stringify(data));
      let refused = false;
      try { window.SmartAutoHide.importSettings('{"zones":{}}'); } catch (e) { refused = true; }
      const now = window.SmartAutoHide.settings;
      return { app: data.app, hasLocal: 'syncWithVivaldi' in JSON.parse(json).settings || 'debug' in JSON.parse(json).settings,
        imported: now.zones.left.openDelay, debug: now.debug, refused };
    });
    assert(r.app === 'better-autohide' && !r.hasLocal && r.imported === 999 && r.debug === false && r.refused, JSON.stringify(r));
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { left: { openDelay: 400 } } }));
  });
  await test('renamed to Better Auto-Hide: new console name, old name and old export files still work', async () => {
    const r = await page.evaluate(() => {
      const same = window.BetterAutoHide === window.SmartAutoHide && typeof window.BetterAutoHide.report === 'function';
      const old = JSON.parse(window.BetterAutoHide.exportSettings());
      old.app = 'smart-autohide';                                   // a file exported before the rename
      old.settings.zones.left.closeDelay = 777;
      window.BetterAutoHide.importSettings(JSON.stringify(old));
      window.BetterAutoHide.openSettings();
      const title = document.querySelector('.sah-dialog .sah-title').textContent;
      document.querySelector('.sah-dialog .sah-close').click();
      return { same, imported: window.BetterAutoHide.settings.zones.left.closeDelay, title };
    });
    assert(r.same && r.imported === 777 && r.title.startsWith('Better Auto-Hide'), JSON.stringify(r));
    await page.evaluate(() => window.BetterAutoHide.set({ zones: { left: { closeDelay: 350 } } }));
  });
  await test('export / import buttons in the settings (download + file picker)', async () => {
    await page.evaluate(() => window.SmartAutoHide.openSettings());
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('.sah-dialog >> text=Export to file')]);
    const text = require('fs').readFileSync(await download.path(), 'utf8');
    assert(download.suggestedFilename() === 'better-autohide-settings.json' && JSON.parse(text).app === 'better-autohide', 'bad export');
    const data = JSON.parse(text); data.settings.zones.right.closeDelay = 1234;
    await page.setInputFiles('.sah-dialog .sah-import-file', { name: 's.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
    await page.waitForFunction(() => window.SmartAutoHide.settings.zones.right.closeDelay === 1234, null, { timeout: 2000 });
    await page.setInputFiles('.sah-dialog .sah-import-file', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('hello') });
    await page.waitForFunction(() => document.querySelector('.sah-dialog .sah-backup-msg').classList.contains('sah-bad'), null, { timeout: 2000 });
    const syncShown = await page.evaluate(() => !document.querySelector('.sah-dialog .sah-sync').hidden);
    await page.evaluate(() => document.querySelector('.sah-dialog .sah-close').click());
    assert(!syncShown, 'sync switch shown without chrome.storage.sync');
    await page.evaluate(() => window.SmartAutoHide.set({ zones: { right: { closeDelay: 400 } } }));
  });
  // Two "devices" = two separate profiles; chrome.storage.sync is faked per device.
  const fakeSync = seed => {
    window.__syncData = seed || {};
    window.__syncSets = 0;
    const listeners = [];
    window.__syncFire = (key, value) => { window.__syncData[key] = value; listeners.forEach(l => l({ [key]: { newValue: value } }, 'sync')); };
    window.chrome = window.chrome || {};
    window.chrome.storage = {
      sync: {
        get(k, cb) { setTimeout(() => cb({ [k]: window.__syncData[k] }), 0); },
        set(o, cb) { window.__syncSets++; Object.assign(window.__syncData, o); setTimeout(() => cb && cb(), 0); },
      },
      onChanged: { addListener: l => listeners.push(l) },
    };
  };
  const device = async seed => {
    const c = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    await c.addInitScript(fakeSync, seed);
    const p = await c.newPage();
    await p.goto(URL);
    await p.waitForFunction(() => window.SmartAutoHide && document.documentElement.hasAttribute('data-sah-active'));
    await sleep(300);
    return { c, p };
  };
  await test('Vivaldi Sync: a fresh device pushes nothing; a change is pushed (without per-device keys)', async () => {
    const A = await device();
    try {
      assert((await A.p.evaluate(() => window.__syncSets)) === 0, 'fresh device pushed its defaults');
      await A.p.evaluate(() => window.SmartAutoHide.set({ zones: { left: { openDelay: 777 } } }));
      await sleep(2600);
      const item = await A.p.evaluate(() => JSON.parse(window.__syncData['smartAutoHide.sync.v1']));
      assert(item.settings.zones.left.openDelay === 777 && item.savedAt > 0 && !('syncWithVivaldi' in item.settings), JSON.stringify(item).slice(0, 200));
      const savedAt = await A.p.evaluate(() => JSON.parse(window.SmartAutoHide.report()).sync.savedAt);
      await A.p.evaluate(() => window.SmartAutoHide.debug(true));    // per-device: not a "change"
      await A.p.evaluate(() => window.SmartAutoHide.debug(false));
      assert((await A.p.evaluate(() => JSON.parse(window.SmartAutoHide.report()).sync.savedAt)) === savedAt, 'debug mode counted as a change');
      globalThis.__syncFromA = await A.p.evaluate(() => window.__syncData);
    } finally { await A.c.close(); }
  });
  await test('Vivaldi Sync: another device adopts it, its own change flows back, older copies are ignored', async () => {
    const B = await device(globalThis.__syncFromA);
    const A = await device(globalThis.__syncFromA);
    try {
      assert((await B.p.evaluate(() => window.SmartAutoHide.settings.zones.left.openDelay)) === 777, 'B did not adopt');
      assert((await B.p.evaluate(() => window.__syncSets)) === 0, 'B pushed back what it just adopted');
      await B.p.evaluate(() => window.SmartAutoHide.set({ zones: { left: { openDelay: 555 } } }));
      await sleep(2600);
      const fromB = await B.p.evaluate(() => window.__syncData['smartAutoHide.sync.v1']);
      await A.p.evaluate(v => window.__syncFire('smartAutoHide.sync.v1', v), fromB);
      await sleep(100);
      assert((await A.p.evaluate(() => window.SmartAutoHide.settings.zones.left.openDelay)) === 555, 'A did not adopt B’s change');
      const old = JSON.stringify({ savedAt: 1, settings: { zones: { left: { openDelay: 111 } } } });
      await A.p.evaluate(v => window.__syncFire('smartAutoHide.sync.v1', v), old);
      await sleep(100);
      assert((await A.p.evaluate(() => window.SmartAutoHide.settings.zones.left.openDelay)) === 555, 'adopted an older copy');
      await A.p.evaluate(() => window.SmartAutoHide.set({ syncWithVivaldi: false }));
      const newer = JSON.stringify({ savedAt: Date.now() + 60000, settings: { zones: { left: { openDelay: 222 } } } });
      await A.p.evaluate(v => window.__syncFire('smartAutoHide.sync.v1', v), newer);
      await sleep(100);
      assert((await A.p.evaluate(() => window.SmartAutoHide.settings.zones.left.openDelay)) === 555, 'adopted although sync is off');
    } finally { await A.c.close(); await B.c.close(); }
  });

  console.log('Windows, focus, downloads, popups (0.8.11)');
  await test('leaving a bar to the page without "relatedTarget" (macOS) closes it normally – no 6 s hold', async () => {
    await page.mouse.move(800, 1); await sleep(400);
    assert((await attr('data-sah-top')) === 'open', 'precondition');
    // macOS: the real move onto the page arrives WITHOUT relatedTarget – swallow the normal event, send that one.
    await page.evaluate(() => {
      window.__block = e => { if (e.isTrusted) e.stopImmediatePropagation(); };
      for (const type of ['pointerout', 'pointerover', 'pointerleave', 'pointerenter']) window.addEventListener(type, window.__block, true);
    });
    await page.mouse.move(800, 500);
    await page.evaluate(() => {
      for (const type of ['pointerout', 'pointerover', 'pointerleave', 'pointerenter']) window.removeEventListener(type, window.__block, true);
      document.querySelector('.mainbar').dispatchEvent(new PointerEvent('pointerout', { bubbles: true, clientX: 800, clientY: 500, relatedTarget: null }));
    });
    await sleep(700);                                               // close delay 350 ms
    const r = { open: await attr('data-sah-top'), why: (await status()).edges.top.staysOpenBecause };
    assert(r.open === null, JSON.stringify(r));
    await page.mouse.move(800, 600); await sleep(300);
  });
  await test('two Vivaldi windows: the mouse arriving in the other window closes this one\u2019s bar at once', async () => {
    await page.mouse.move(800, 1); await sleep(400);
    assert((await attr('data-sah-top')) === 'open', 'precondition');
    const other = await ctx.newPage();
    try {
      await other.goto(URL);
      await other.waitForFunction(() => window.BetterAutoHide && document.documentElement.hasAttribute('data-sah-active'));
      await sleep(300);
      // Two windows side by side are not maximized: leaving over the shared edge looks like the
      // window frame, so the bar would wait 500 ms – unless the other window says the mouse is there.
      await page.evaluate(() => {
        document.getElementById('browser').classList.remove('maximized');
        document.documentElement.dispatchEvent(new MouseEvent('mouseleave', { clientX: 1599, clientY: 20 }));
      });
      await other.mouse.move(400, 400); await other.mouse.move(410, 405);
      await sleep(150);
      assert((await attr('data-sah-top')) === null, 'bar still open while the mouse is in the other window');
    } finally { await other.close(); await page.evaluate(() => document.getElementById('browser').classList.add('maximized')); }
    await page.mouse.move(800, 600); await sleep(300);
  });
  await test('switching apps while the ignore key is down does not leave the zones disabled', async () => {
    await page.evaluate(() => window.BetterAutoHide.set({ ignoreModifier: 'shift' }));
    await page.keyboard.down('Shift');
    await sleep(50);
    const away = await page.evaluate(() => document.querySelector('.sah-strip[data-edge="right"]').classList.contains('sah-ignored'));
    await page.evaluate(() => {                                    // Vivaldi loses focus; the key is released in the other app
      const orig = document.hasFocus.bind(document);
      document.hasFocus = () => false;
      window.dispatchEvent(new Event('blur'));
      setTimeout(() => { document.hasFocus = orig; }, 100);
    });
    await sleep(200);
    const after = await page.evaluate(() => document.querySelector('.sah-strip[data-edge="right"]').classList.contains('sah-ignored'));
    await page.evaluate(() => window.BetterAutoHide.set({ ignoreModifier: 'none' }));
    await page.keyboard.up('Shift');
    assert(away && !after, `away=${away} after=${after}`);
    await page.mouse.move(800, 450); await sleep(300);
  });
  await test('downloads: the panel edge shows when a download starts, stays while it runs, hides after it finished', async () => {
    await page.evaluate(() => window.BetterAutoHide.set({ dlHideAfterMs: 600 }));
    await page.mouse.move(800, 450);
    await page.evaluate(() => window.__dlStart(1));
    await sleep(100);
    const shown = await attr('data-sah-right');
    await sleep(4600);                                              // longer than a normal panel notification
    const kept = await attr('data-sah-right');
    await page.evaluate(() => window.__dlEnd(1));
    await sleep(300);
    const afterEnd = await attr('data-sah-right');
    await sleep(1300);                                              // 600 ms + the bar's own close delay
    const hidden = await attr('data-sah-right');
    assert(shown === 'open' && kept === 'open' && afterEnd === 'open' && hidden === null, JSON.stringify({ shown, kept, afterEnd, hidden }));
    await sleep(300);
  });
  await test('downloads: moving the mouse onto it and away ends that early; finishing then shows it briefly', async () => {
    await page.evaluate(() => window.__dlStart(2));
    await sleep(100);
    await page.mouse.move(1500, 450, { steps: 3 });                // onto the panel …
    await page.mouse.move(800, 450, { steps: 3 });                 // … and away
    await sleep(800);
    const dismissed = await attr('data-sah-right');
    await page.evaluate(() => window.__dlEnd(2, 'interrupted'));
    await sleep(150);
    const onFinish = await attr('data-sah-right');
    await sleep(1500);
    const gone = await attr('data-sah-right');
    assert(dismissed === null && onFinish === 'open' && gone === null, JSON.stringify({ dismissed, onFinish, gone }));
  });
  await test('downloads: a Downloads button on a toolbar wins over the panel edge; settings group present', async () => {
    const r = await page.evaluate(() => {
      const b = document.createElement('button'); b.setAttribute('name', 'Downloads'); b.id = 'dl-btn';
      document.querySelector('.mainbar').appendChild(b);
      return true;
    });
    await page.evaluate(() => window.__dlStart(3));
    await sleep(150);
    const top = await attr('data-sah-top'), right = await attr('data-sah-right');
    await page.evaluate(() => window.__dlEnd(3));
    await page.evaluate(() => document.getElementById('dl-btn').remove());
    await sleep(1200);
    const ui = await page.evaluate(() => { window.BetterAutoHide.openSettings(); const g = document.querySelector('.sah-dialog .sah-downloads'); const v = !!g && !g.hidden; document.querySelector('.sah-dialog .sah-close').click(); return v; });
    await page.evaluate(() => window.BetterAutoHide.set({ dlHideAfterMs: 3000 }));
    assert(r && top === 'open' && right === null && ui, JSON.stringify({ top, right, ui }));
    await page.mouse.move(800, 600); await sleep(500);
  });
  await test('a panel floating over the page (panel container keeps its width) is announced too', async () => {
    await page.evaluate(() => { const c = document.getElementById('panels-container'); c.style.width = '260px'; c.style.overflow = 'visible';
      document.querySelector('.panel-group').style.width = '0px'; });
    await sleep(600);
    await page.evaluate(() => { document.querySelector('.panel-group').style.width = '300px'; });
    await sleep(300);
    const open = await attr('data-sah-right');
    await page.evaluate(() => { const c = document.getElementById('panels-container'); c.style.width = ''; c.style.overflow = '';
      document.querySelector('.panel-group').style.width = ''; });
    assert(open === 'open', 'overlay panel not announced');
    await sleep(4500);
  });
  await test('popups at the top (Tab Button / Ctrl+Shift+A) move below the open top bar; menus from the bar stay', async () => {
    await page.evaluate(() => {
      const pop = document.createElement('div'); pop.id = 'tabpop'; pop.setAttribute('role', 'dialog');
      pop.style.cssText = 'position:fixed;top:2px;right:60px;width:420px;height:300px;background:#222';
      document.body.append(pop);
    });
    await sleep(100);
    const closedTop = await page.evaluate(() => document.getElementById('tabpop').getBoundingClientRect().top);
    await page.mouse.move(800, 1);
    await sleep(600);
    await page.evaluate(() => {                                    // a menu opened from a button on the (now open) bar
      const mb = document.querySelector('.mainbar').getBoundingClientRect();
      const menu = document.createElement('div'); menu.id = 'barmenu'; menu.setAttribute('role', 'menu');
      menu.style.cssText = `position:fixed;top:${Math.round(mb.bottom + 2)}px;left:200px;width:200px;height:120px;background:#333`;
      document.body.append(menu);
    });
    await sleep(400);                                               // popups are checked while the top bar is open
    const r = await page.evaluate(() => ({ pop: document.getElementById('tabpop').getBoundingClientRect().top,
      menuPushed: document.getElementById('barmenu').hasAttribute('data-sah-push'),
      tileBottom: document.querySelector('.sah-tile[data-sah-tile="top"]').getBoundingClientRect().bottom }));
    await page.mouse.move(800, 600);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-sah-top'), null, { timeout: 3000 });
    await sleep(400);
    const back = await page.evaluate(() => { const v = document.getElementById('tabpop').getBoundingClientRect().top; document.getElementById('tabpop').remove(); document.getElementById('barmenu').remove(); return v; });
    assert(closedTop < 5 && r.pop >= r.tileBottom && !r.menuPushed && back < 5, JSON.stringify({ closedTop, ...r, back }));
  });

  console.log('Popups next to the bars, Downloads popup (0.8.12)');
  // Like Vivaldi 8.3: popups are children of #browser (not of the bar), far BELOW our tiles (z-index 10).
  const addPopup = css => page.evaluate(c => {
    const pop = document.createElement('div'); pop.id = 'pop'; pop.className = 'button-popup'; pop.setAttribute('role', 'dialog');
    pop.style.cssText = 'position:absolute;z-index:10;width:380px;height:250px;background:#222;' + c;
    document.getElementById('browser').append(pop);
  }, css);
  const away = async () => { await page.mouse.move(800, 300, { steps: 3 }); await sleep(900); };
  await test('a popup under the left bar (Ctrl+Shift+A) moves next to it, stays under the mouse, then goes back', async () => {
    await away();
    await addPopup('left:3px;bottom:42px');
    await sleep(100);
    const before = (await rect('#pop')).x;
    await page.mouse.move(1, 300); await sleep(900);
    const pushed = (await rect('#pop')).x, tile = (await rect('.sah-tile[data-sah-tile="left"]')).r;
    await page.mouse.move(tile + 200, 750, { steps: 4 }); await sleep(1000);
    const hovered = { x: (await rect('#pop')).x, bar: await attr('data-sah-left') };
    await away();
    const back = (await rect('#pop')).x;
    await page.evaluate(() => document.getElementById('pop').remove());
    assert(before === 3 && pushed >= tile && pushed < tile + 20 && hovered.x === pushed && hovered.bar === null && back === 3,
      JSON.stringify({ before, pushed, tile, hovered, back }));
  });
  await test('popups under the right and the bottom bar move next to them; one placed beside its button stays', async () => {
    await addPopup('right:3px;top:300px');
    await page.mouse.move(1599, 200); await sleep(1000);
    const right = (await rect('#pop')).r, tile = (await rect('.sah-tile[data-sah-tile="right"]')).x;
    await page.evaluate(x => { const p = document.getElementById('pop'); p.style.right = (innerWidth - x - 2) + 'px'; }, tile);
    await sleep(500);
    const beside = await page.evaluate(() => document.getElementById('pop').hasAttribute('data-sah-push'));
    await away();
    await page.evaluate(() => { const f = document.getElementById('footer'); f.textContent = 'status'; f.style.cssText = 'height:30px;flex:none'; const p = document.getElementById('pop'); p.style.right = '600px'; p.style.top = ''; p.style.bottom = '3px'; window.BetterAutoHide.rescan(); });
    await sleep(500);
    await page.mouse.move(300, 899); await sleep(1000);
    const bottom = (await rect('#pop')).b, bar = (await rect('.sah-tile[data-sah-tile="bottom"]')).y;
    await away();
    await page.evaluate(() => { document.getElementById('pop').remove(); const f = document.getElementById('footer'); f.textContent = ''; f.style.cssText = ''; window.BetterAutoHide.rescan(); });
    await sleep(400);
    assert(right <= tile && right > tile - 20 && !beside && bottom <= bar && bottom > bar - 20, JSON.stringify({ right, tile, beside, bottom, bar }));
  });
  await test('a popup that is still sliding is not measured wrongly (slow animation)', async () => {
    const old = (await settings()).look.animationMs;
    await page.evaluate(() => window.BetterAutoHide.set({ look: { animationMs: 1200 } }));
    await addPopup('left:3px;bottom:42px');
    await page.mouse.move(1, 300);
    await page.waitForFunction(() => document.getElementById('pop').hasAttribute('data-sah-push'), null, { timeout: 3000 });
    const goal = () => page.evaluate(() => document.getElementById('pop').style.getPropertyValue('--sah-push-x'));
    const seen = [];
    for (let i = 0; i < 6; i++) { seen.push(await goal()); await sleep(130); }   // re-checked every 250 ms meanwhile
    await sleep(1000); seen.push(await goal());
    await away(); await sleep(400);
    await page.evaluate(ms => { document.getElementById('pop').remove(); window.BetterAutoHide.set({ look: { animationMs: ms } }); }, old);
    await sleep(200);
    assert(new Set(seen).size === 1 && (await settings()).look.opacity === 80, seen.join());
  });
  // Vivaldi's "Floating Panel" option: the bar keeps the width of its icons, the panel sticks out of it.
  const floatPanel = (sel, side, width) => page.evaluate(([q, sd, w]) => {
    const p = document.querySelector(q); p.style.cssText = `position:absolute;top:0;bottom:0;${sd}:100%;width:${w}px`;
  }, [sel, side, width]);
  await test('floating panel: the mouse on it keeps the bar open; it hides completely with the bar and comes back with it', async () => {
    await away();
    await floatPanel('#panels-container .panel-group', 'right', 0); await sleep(500);
    const small = (await rect('#panels-container')).x;
    await page.mouse.move(1599, 300); await sleep(800);
    await floatPanel('#panels-container .panel-group', 'right', 300);
    const bar = (await rect('#panels-container')).x;
    await page.mouse.move(bar - 150, 400, { steps: 3 }); await sleep(900);
    const on = { bar: await attr('data-sah-right'), r: (await rect('#panels-container .panel-group')).r };
    await away();
    const hidden = { bar: await attr('data-sah-right'), x: (await rect('#panels-container .panel-group')).x };
    await page.mouse.move(1599, 300); await sleep(900);
    const again = (await rect('#panels-container .panel-group')).r;
    await away();
    await floatPanel('#panels-container .panel-group', 'right', 0);  // Vivaldi closes it (click on the page)
    await sleep(900);
    const after = (await rect('#panels-container')).x;
    assert(on.bar === 'open' && on.r === bar && hidden.bar === null && hidden.x >= 1600 && again === bar && after === small,
      JSON.stringify({ small, bar, on, hidden, again, after }));
  });
  await test('floating panel on the left hides completely too', async () => {
    await page.evaluate(() => { const p = document.createElement('div'); p.className = 'panel-group'; p.id = 'leftpanel'; document.querySelector('.tabbar-wrapper').append(p); });
    await floatPanel('#leftpanel', 'left', 0);
    await page.mouse.move(1, 300); await sleep(800);
    await floatPanel('#leftpanel', 'left', 300);
    await away();
    const r = (await rect('#leftpanel')).r;
    await page.evaluate(() => document.getElementById('leftpanel').remove());
    await sleep(700);
    assert(r <= 0, 'right end at ' + r);
  });
  await test('floating panel: Vivaldi opening one for the very first time shows the edge', async () => {
    await page.evaluate(() => { window.__pg = document.querySelector('#panels-container .panel-group'); window.__pg.remove(); });
    await sleep(700);
    const before = await attr('data-sah-right');
    await page.evaluate(() => { const p = document.createElement('div'); p.className = 'panel-group'; p.id = 'firstpanel';
      p.style.cssText = 'position:absolute;top:0;bottom:0;right:100%;width:300px'; document.getElementById('panels-container').prepend(p); });
    await sleep(400);
    const shown = await attr('data-sah-right');
    await sleep(5000);
    const later = { bar: await attr('data-sah-right'), x: (await rect('#firstpanel')).x };
    await page.evaluate(() => { document.getElementById('firstpanel').remove(); window.__pg.style.cssText = ''; document.getElementById('panels-container').prepend(window.__pg); });
    await sleep(5500);
    assert(before === null && shown === 'open' && later.bar === null && later.x >= 1600, JSON.stringify({ before, shown, later }));
  });
  // Vivaldi's Downloads popup: closes on Escape and hands the focus back to where it was (here: the address field).
  const addDownloadsPopup = () => page.evaluate(() => {
    if (!document.getElementById('dl-own')) {
      const b = document.createElement('button'); b.id = 'dl-own'; b.dataset.name = 'DownloadButton'; b.title = 'Downloads';
      document.getElementById('switch').append(b);
    }
    const pop = document.createElement('div'); pop.id = 'dlpop'; pop.className = 'download-popout button-popup button-popup-pos-left'; pop.setAttribute('role', 'dialog');
    pop.style.cssText = 'position:absolute;z-index:10;right:275px;bottom:3px;width:360px;height:500px;background:#333';
    pop.innerHTML = '<input id="dlsearch" type="text">';
    pop.addEventListener('keydown', e => { if (e.keyCode === 27) { e.stopPropagation(); setTimeout(() => { pop.remove(); document.getElementById('url').focus(); }, 10); } });
    document.getElementById('browser').append(pop);
    document.getElementById('dlsearch').focus();
  });
  const dlState = async () => ({ bar: await attr('data-sah-right'), popup: await page.evaluate(() => !!document.getElementById('dlpop')), top: await attr('data-sah-top') });
  const same = (a, bar, popup) => a.bar === bar && a.popup === popup && a.top === null;
  await test('Downloads popup: the mouse on it keeps the bar open; leaving it closes both, the top bar stays shut', async () => {
    await page.evaluate(() => window.__dlStart(20));
    await addDownloadsPopup();
    await page.mouse.move(1150, 700, { steps: 4 });                 // straight onto the popup, never on the bar
    await sleep(1200);
    const onPopup = await dlState();
    await page.mouse.move(1450, 700, { steps: 4 }); await sleep(300);  // onto the bar, …
    await page.mouse.move(800, 300); await sleep(100);                 // … the page (from now on the download no longer holds the bar) …
    await page.mouse.move(1150, 700, { steps: 4 }); await sleep(1500); // … and back onto the popup in time
    const stillOn = await dlState();
    await page.mouse.move(800, 300, { steps: 4 }); await sleep(1000);
    const left = await dlState();
    await page.evaluate(() => { window.__dlEnd(20); document.activeElement.blur(); });
    await sleep(4000);
    assert(same(onPopup, 'open', true) && same(stillOn, 'open', true) && same(left, null, false), JSON.stringify({ onPopup, stillOn, left }));
  });
  await test('Downloads popup: goes with the bar when the download has finished; typing in it keeps both', async () => {
    await page.evaluate(() => window.BetterAutoHide.set({ dlHideAfterMs: 500 }));
    await page.evaluate(() => window.__dlStart(21));
    await addDownloadsPopup();
    await sleep(300);
    await page.keyboard.type('abc');
    await page.evaluate(() => window.__dlEnd(21));
    await sleep(1800);
    const typing = await dlState();
    await page.evaluate(() => document.activeElement.blur()); await sleep(1000);
    const done = await dlState();
    await page.evaluate(() => { window.BetterAutoHide.set({ dlHideAfterMs: 3000 }); document.activeElement.blur(); });
    assert(same(typing, 'open', true) && same(done, null, false), JSON.stringify({ typing, done }));
  });
  await test('Downloads popup: Vivaldi\u2019s own Downloads button decides the edge, not another "download" button', async () => {
    await page.evaluate(() => { const b = document.createElement('button'); b.id = 'dl-ext'; b.title = 'Video Downloader'; document.querySelector('.mainbar').append(b); });
    await page.evaluate(() => window.__dlStart(22));
    await sleep(200);
    const r = await dlState();
    await page.evaluate(() => { window.__dlEnd(22); for (const id of ['dl-ext', 'dl-own']) document.getElementById(id).remove(); });
    await sleep(4000);
    assert(r.bar === 'open' && r.top === null, JSON.stringify(r));
  });

  console.log('The page keeps still (0.8.13)');
  // Every size the <webview> has at any moment of a scan reaches the page (another process) – so look at all of them.
  const sizesDuring = action => page.evaluate(async code => {
    const wv = document.getElementById('page'), seen = new Set(), P = Element.prototype, orig = P.getBoundingClientRect;
    const note = () => seen.add(`${wv.offsetWidth}x${wv.offsetHeight}`);
    note();
    P.getBoundingClientRect = function () { note(); return orig.call(this); };
    try { await (0, eval)(`(async () => { ${code} })()`); } finally { P.getBoundingClientRect = orig; }
    note();
    return [...seen];
  }, action);
  await test('measuring the bars never resizes the page, not even for a moment', async () => {
    await page.mouse.move(800, 450); await sleep(600);
    const rescan = await sizesDuring('window.BetterAutoHide.rescan()');
    const panel = await sizesDuring(`const g = document.querySelector('.panel-group'); g.style.width = '300px'; await new Promise(r => setTimeout(r, 700)); g.style.width = ''; await new Promise(r => setTimeout(r, 700));`);
    const left = await page.evaluate(() => document.querySelectorAll('[data-sah-hold]').length + document.getElementById('sah-hold').textContent.length);
    assert(rescan.join() === '1600x900' && panel.join() === '1600x900' && left === 0, JSON.stringify({ rescan, panel, left }));
    await sleep(4500);                                              // the panel was announced: let it hide again
  });
  await test('switching an edge off gives its margin back to the page, in one step', async () => {
    const pad = () => page.evaluate(() => getComputedStyle(document.getElementById('webview-container')).paddingRight);
    const on = await pad();
    const steps = await sizesDuring('window.BetterAutoHide.set({ zones: { right: { enabled: false } } })');
    const off = await pad();
    await page.evaluate(() => window.BetterAutoHide.set({ zones: { right: { enabled: true } } }));
    await sleep(300);
    const again = await pad();
    assert(on === '0px' && off === '6px' && again === '0px' && steps.length === 2, JSON.stringify({ on, off, again, steps }));
  });
  await test('a scan that fails halfway does not leave the page stuck at a fixed size', async () => {
    const r = await page.evaluate(() => {
      const P = Element.prototype, orig = P.closest; let failed = false;
      P.closest = () => { throw new Error('test'); };
      try { window.BetterAutoHide.rescan(); } catch (err) { failed = true; } finally { P.closest = orig; }
      const held = document.querySelectorAll('[data-sah-hold]').length;
      window.BetterAutoHide.rescan();
      return { failed, held, w: document.getElementById('page').offsetWidth };
    });
    assert(r.failed && r.held === 0 && r.w === 1600, JSON.stringify(r));
  });

  console.log('Multiple windows (0.3.0)');
  await test('settings are global: a change in one window applies live in another', async () => {
    const other = await ctx.newPage();
    await other.goto(URL);
    await other.waitForFunction(() => window.SmartAutoHide && document.documentElement.hasAttribute('data-sah-active'));
    await page.evaluate(() => window.SmartAutoHide.set({ debug: true, zones: { top: { triggerSize: 40 } } }));
    await sleep(400);
    const o = await other.evaluate(() => ({
      trigger: document.documentElement.style.getPropertyValue('--sah-trigger-top'),
      debug: document.documentElement.hasAttribute('data-sah-debug'),
    }));
    assert(o.trigger === '40px' && o.debug, 'other window: ' + JSON.stringify(o));
    await page.evaluate(() => window.SmartAutoHide.set({ enabled: false }));
    await sleep(400);
    const off = await other.evaluate(() => ({
      active: document.documentElement.hasAttribute('data-sah-active'),
      x: Math.round(document.querySelector('#webview-container').getBoundingClientRect().x),
    }));
    assert(!off.active && off.x === 250, 'other window did not return to the normal UI: ' + JSON.stringify(off));
    await page.evaluate(() => window.SmartAutoHide.set({ enabled: true, debug: false, zones: { top: { triggerSize: 3 } } }));
    await sleep(400);
    assert(await other.evaluate(() => document.documentElement.hasAttribute('data-sah-active')), 'other window did not re-enable');
    await other.close();
  });
  await test('a separate settings window is left alone (no auto-hide, no strips) but shows the settings', async () => {
    const sw = await ctx.newPage();
    await sw.goto(`${BASE}/test/mock-settings-window.html`);
    await sw.waitForFunction(() => window.SmartAutoHide);
    await sleep(600);
    const r = await sw.evaluate(() => ({
      status: window.SmartAutoHide.status(),
      strips: document.querySelectorAll('.sah-strip').length,
      tagged: document.querySelectorAll('[data-sah-zone]').length,
      headerY: document.getElementById('header').getBoundingClientRect().y,
      inline: !!document.querySelector('.sah-settings.sah-mode-inline'),
      note: !document.querySelector('.sah-settings .sah-note').hidden,
    }));
    assert(!r.status.active && !r.status.browserWindow, 'treated as browser window');
    assert(r.strips === 0 && r.tagged === 0 && r.headerY === 0, 'modified the settings window: ' + JSON.stringify(r));
    assert(r.inline && r.note, 'settings / note missing');
    await sw.close();
  });

  console.log('Settings');
  await test('settings are embedded below Vivaldi’s "UI Auto-hide" section', async () => {
    await page.evaluate(() => window.openMockSettings());
    await sleep(500);
    const ok = await page.evaluate(() => {
      const ours = document.querySelector('.sah-settings.sah-mode-inline');
      return !!ours && ours.previousElementSibling.querySelector('h2').textContent === 'UI Auto-hide';
    });
    assert(ok, 'inline settings not found after anchor');
  });
  await test('number field accepts "17s" beyond the slider range', async () => {
    await page.evaluate(() => { for (const d of document.querySelectorAll('.sah-mode-inline .sah-zone')) d.open = true; });
    const field = page.locator('.sah-mode-inline .sah-zone[data-edge="left"] .sah-range-row').nth(0).locator('.sah-num');
    await field.fill('17s');
    await field.press('Tab');
    const s = await settings();
    assert(s.zones.left.openDelay === 17000, 'openDelay ' + s.zones.left.openDelay);
    const beyond = await page.evaluate(() => document.querySelector('.sah-mode-inline .sah-zone[data-edge="left"] .sah-range-row').classList.contains('sah-beyond'));
    assert(beyond, 'beyond-range hint not shown');
    const shown = await field.inputValue();
    assert(shown === '17000', 'field shows ' + shown);
  });
  await test('invalid input is flagged and reverted, settings untouched', async () => {
    const field = page.locator('.sah-mode-inline .sah-zone[data-edge="left"] .sah-range-row').nth(1).locator('.sah-num');
    await field.fill('abc');
    const invalid = await field.evaluate(el => el.classList.contains('sah-invalid'));
    assert(invalid, 'not flagged');
    await field.press('Tab');
    assert((await field.inputValue()) === '350', 'not reverted: ' + (await field.inputValue()));
    assert((await settings()).zones.left.closeDelay === 350, 'setting changed');
  });
  await test('settings persist across reloads', async () => {
    await sleep(300);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('smartAutoHide.settings.v1')));
    assert(stored.zones.left.openDelay === 17000, 'not stored');
  });
  await test('disabling an edge puts its bar back into the layout', async () => {
    await page.locator('.sah-mode-inline .sah-zone[data-edge="left"] .sah-check input').first().uncheck();
    await sleep(100);
    const tb = await rect('.tabbar-wrapper');
    const wc = await rect('#webview-container');
    assert(Math.round(tb.x) === 0 && Math.round(wc.x) === 250, `tab bar ${tb.x}, page ${wc.x}`);
    const strips = await page.evaluate(() => document.querySelectorAll('.sah-strip').length);
    assert(strips === 2, 'strips ' + strips);
  });
  await test('Vivaldi’s own auto-hide switched on → mod pauses and warns', async () => {
    await page.evaluate(() => { const b = document.getElementById('browser'); b.classList.remove('auto-hide-off'); b.classList.add('auto-hide-on'); });
    await sleep(100);
    const s = await status();
    assert(!s.active && s.vivaldiAutoHideOn, 'not paused');
    assert((await attr('data-sah-active')) === null, 'overlay still active');
    const warnVisible = await page.evaluate(() => !document.querySelector('.sah-mode-inline .sah-warning').hidden);
    assert(warnVisible, 'warning hidden');
    await page.evaluate(() => { const b = document.getElementById('browser'); b.classList.remove('auto-hide-on'); b.classList.add('auto-hide-off'); });
    await sleep(100);
    assert((await status()).active, 'did not resume');
  });
  await test('right-click on a screen edge opens the settings dialog', async () => {
    await page.mouse.click(800, 1, { button: 'right' });
    await sleep(50);
    assert(await page.evaluate(() => !!document.querySelector('.sah-backdrop .sah-settings')), 'no dialog');
    await page.keyboard.press('Escape');
    await sleep(50);
    assert(await page.evaluate(() => !document.querySelector('.sah-backdrop')), 'dialog did not close');
  });
  await test('reset restores defaults (two-step button)', async () => {
    const btn = page.locator('.sah-mode-inline .sah-actions .sah-btn').last();
    await btn.click(); await btn.click();
    await sleep(100);
    const s = await settings();
    assert(s.zones.left.enabled && s.zones.left.openDelay === 400, JSON.stringify(s.zones.left));
  });
  await test('no console errors', async () => {
    assert(errors.length === 0, errors.join(' | '));
  });

  await browser.close();
  server.close();
  const failed = results.filter(r => !r[0]).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch(err => { console.error(err); process.exit(1); });
