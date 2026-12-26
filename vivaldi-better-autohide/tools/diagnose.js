/*
 * Better Auto-Hide – diagnostics for bug reports.
 *
 * 1. Open vivaldi://inspect/#apps and click "inspect" below the entry with window.html.
 * 2. In the DevTools "Console" tab paste this whole file and press Enter
 *    (if pasting is blocked, type "allow pasting" first).
 * 3. Within 15 seconds move the mouse to the edges of the Vivaldi window.
 * 4. The result is copied to the clipboard – attach it to your GitHub issue.
 *
 * Reads only structure, class names and positions – no URLs, page content or tab titles
 * (only the headings of an open settings page, to locate the "UI Auto-hide" section).
 */
(async () => {
  const cp = copy;
  const gel = typeof getEventListeners === 'function' ? getEventListeners : null;
  const d = document;
  const t0 = performance.now();
  const desc = el => el ? (el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') +
    (el.classList && el.classList.length ? '.' + [...el.classList].join('.') : '')).slice(0, 160) : null;
  const rect = el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(','); };
  const skip = ['script', 'style', 'svg', 'link', 'path'];
  const tree = (el, depth = 0, max = 3) => (!el || depth > max) ? null : {
    n: desc(el), r: rect(el),
    c: [...el.children].filter(c => !skip.includes(c.tagName.toLowerCase())).slice(0, 15)
      .map(c => tree(c, depth + 1, max)).filter(Boolean),
  };

  const candidates = ['#app', '#browser', '#header', '#main', '.mainbar', '.bookmark-bar', '.tabbar-wrapper',
    '#tabs-container', '#tabs-tabbar-container', '#panels-container', '#switch', '#webview-container', 'webview', '#footer'];
  const landmarks = Object.fromEntries(candidates.map(s => {
    const el = d.querySelector(s);
    return [s, el ? { n: desc(el), r: rect(el), zone: el.getAttribute('data-sah-zone') } : null];
  }));

  const settingsHeadings = [...d.querySelectorAll('section.setting-section')]
    .map(s => (s.querySelector('h1, h2, h3, h4, header')?.textContent || '').trim().slice(0, 60));

  const listeners = {};
  const types = ['mousemove', 'mouseleave', 'mouseout', 'mouseover', 'pointermove', 'pointerout', 'blur', 'focusin'];
  if (gel) {
    for (const [name, tgt] of [['window', window], ['document', d], ['#app', d.querySelector('#app')], ['#browser', d.querySelector('#browser')]]) {
      if (!tgt) continue;
      listeners[name] = Object.fromEntries(Object.entries(gel(tgt)).filter(([k]) => types.includes(k)).map(([k, v]) => [k, v.length]));
    }
  }

  const changes = [];
  const mo = new MutationObserver(ms => {
    for (const m of ms) {
      if (changes.length >= 200) return;
      const el = m.target;
      if (el.closest && el.closest('.tab-strip')) continue;
      const time = Math.round(performance.now() - t0);
      if (m.attributeName === 'class') {
        const old = new Set((m.oldValue || '').split(/\s+/).filter(Boolean));
        const now = new Set(el.classList);
        const add = [...now].filter(c => !old.has(c));
        const rem = [...old].filter(c => !now.has(c));
        if (add.length || rem.length) changes.push({ t: time, el: desc(el), add, rem });
      } else if (m.attributeName && m.attributeName.startsWith('data-sah')) {
        changes.push({ t: time, el: desc(el), attr: m.attributeName, to: el.getAttribute(m.attributeName) });
      }
    }
  });
  mo.observe(d.documentElement, { subtree: true, attributes: true, attributeOldValue: true });

  console.log('%c▶ Recording for 15 s: move the mouse to the window edges now.', 'font-size:14px;color:#e44');
  await new Promise(r => setTimeout(r, 15000));
  mo.disconnect();

  const result = {
    ua: navigator.userAgent,
    language: navigator.language,
    viewport: [innerWidth, innerHeight, devicePixelRatio],
    screen: [screen.availLeft, screen.availTop, screen.availWidth, screen.availHeight],
    browserClasses: desc(d.querySelector('#browser')),
    betterAutoHide: window.BetterAutoHide ? { version: window.BetterAutoHide.version, status: window.BetterAutoHide.status(), settings: window.BetterAutoHide.settings } : 'not loaded',
    landmarks,
    settingsHeadings,
    listeners,
    tree: tree(d.querySelector('#browser')),
    changes,
  };
  cp(JSON.stringify(result, null, 1));
  console.log('%c✔ Done – result copied to the clipboard.', 'font-size:14px;color:#2a2');
})();
