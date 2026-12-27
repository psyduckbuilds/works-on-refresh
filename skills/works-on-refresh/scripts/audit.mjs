#!/usr/bin/env node
// Visits every page twice, by clicking and by direct load, and reports what differs. Usage: node audit.mjs <url> [--out dir] [--max 12] [--links 40]
//   [--header css] [--ignore css] [--only nav,hash,colour,flicker,storage,lcp,hidden]
// Exit code: 0 all pass, 1 a check failed, 2 the audit could not run.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const CHECKS = {
  nav: 'Click vs refresh', hash: 'Hash landing', colour: 'Colour sweep', flicker: 'First-frame flicker',
  storage: 'Storage blocked', lcp: 'LCP cause', hidden: 'Hidden after scroll',
};
const die = (m) => { console.error(m); process.exit(2); };
let args;
try {
  args = parseArgs({ allowPositionals: true, options: {
    out: { type: 'string', default: '.works-on-refresh' }, max: { type: 'string', default: '12' }, links: { type: 'string', default: '40' },
    header: { type: 'string', default: '' }, ignore: { type: 'string', default: '' }, only: { type: 'string', default: Object.keys(CHECKS).join(',') },
  } });
} catch (e) { die(e.message); }
const opt = args.values;
const only = new Set(opt.only.split(','));
for (const k of only) if (!CHECKS[k]) die(`Unknown check "${k}". Known: ${Object.keys(CHECKS).join(', ')}`);
if (!args.positionals[0]) die('Usage: node audit.mjs <url> [--out dir] [--max pages] [--links n] [--header css] [--ignore css] [--only checks]');
const start = new URL(args.positionals[0]);
let chromium;
try { ({ chromium } = createRequire(path.join(process.cwd(), 'x.js'))('playwright')); } catch { die('Playwright is not installed here. Run from a folder that has it.'); }

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const res = Object.fromEntries(Object.keys(CHECKS).map((k) => [k, { ran: 0, fails: new Set(), notes: new Set() }]));
const fail = (k, m) => res[k].fails.add(m);
const note = (k, m) => res[k].notes.add(m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (p) => p.replace(/index\.html$/, '').replace(/(.)\/$/, '$1');
const where = (u) => { const x = new URL(u); return norm(x.pathname) + x.search; };
async function pool(items, n, fn) {
  const q = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); }));
}

// Runs in the page before any site script.
function helpers({ header, ignore }) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true }); const cache = new Map();
  const rgba = (c) => {
    if (!cache.has(c)) { cx.clearRect(0, 0, 1, 1); cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); cache.set(c, [...cx.getImageData(0, 0, 1, 1).data]); }
    return cache.get(c);
  };
  const lum = ([r, g, b]) => [r, g, b].map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const shown = (el) => {
    if (getComputedStyle(el).visibility === 'hidden') return false;
    let o = 1; for (let e = el; e; e = e.parentElement) o *= +getComputedStyle(e).opacity;
    return o >= 0.05;
  };
  // Also false when a mask (overflow hidden ancestor) clips the element away.
  const painted = (el) => {
    const r = el.getBoundingClientRect(); if (!r.width || !r.height || !shown(el)) return false;
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      if (getComputedStyle(e).overflowY === 'visible') continue;
      const c = e.getBoundingClientRect(); if (r.bottom <= c.top + 1 || r.top >= c.bottom - 1) return false;
    }
    return true;
  };
  const ignored = (el) => !!el.closest('[aria-hidden="true"], [hidden], [inert], dialog, [role="dialog"], [popover], [role="tooltip"], [role="tabpanel"], details:not([open])') || (ignore && !!el.closest(ignore));
  const pageBg = () => { for (const e of [document.documentElement, document.body]) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 250) return c; } return [255, 255, 255, 255]; };
  // Solid colour behind a point, or null when an image, video, canvas or gradient is there.
  const behind = (x, y, el) => {
    const layers = []; const stack = document.elementsFromPoint(x, y);
    for (const e of stack.slice(Math.max(0, stack.indexOf(el)))) {
      if (/^(IMG|VIDEO|CANVAS|PICTURE|IFRAME|svg)$/.test(e.tagName) && e !== el) return null;
      const s = getComputedStyle(e); if (s.backgroundImage !== 'none' || s.mixBlendMode !== 'normal') return null;
      // Buttons often paint their fill with a pseudo-element, whose place in the stack can't be read.
      const r = e.getBoundingClientRect();
      if (['::before', '::after'].some((n) => { const q = getComputedStyle(e, n); return q.content !== 'none' && q.position === 'absolute' && (rgba(q.backgroundColor)[3] || q.backgroundImage !== 'none') && parseFloat(q.width) * parseFloat(q.height) > r.width * r.height * 0.5; })) return null;
      const c = rgba(s.backgroundColor); if (c[3]) layers.push(c); if (c[3] > 250) break;
    }
    let out = layers.length && layers.at(-1)[3] > 250 ? layers.pop() : pageBg();
    for (const c of layers.reverse()) out = out.map((v, i) => i === 3 ? 255 : c[i] * c[3] / 255 + v * (1 - c[3] / 255));
    return out;
  };
  const findHeader = () => {
    if (header) return document.querySelector(header);
    return [...document.querySelectorAll('header, nav, body *')].find((e) => {
      const r = e.getBoundingClientRect(); if (r.width < innerWidth * 0.5 || r.height < 20 || r.height > innerHeight * 0.3 || r.top > 40 || r.bottom < 0) return false;
      return /fixed|sticky/.test(getComputedStyle(e).position) && e.querySelector('a, button');
    });
  };
  const textEls = (root) => [...root.querySelectorAll('h1,h2,h3,h4,p,li,a,button,span,dt,dd')].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()));
  const unreadable = (els, min) => {
    for (const e of els) {
      const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (r.width < 4 || r.height < 4 || x < 0 || x > innerWidth || y < 0 || y > innerHeight || ignored(e) || !painted(e)) continue;
      const s = getComputedStyle(e); const fg = rgba(s.color); let o = 1; for (let a = e; a; a = a.parentElement) o *= +getComputedStyle(a).opacity;
      if (o < 0.9 || fg[3] < 128 || s.mixBlendMode !== 'normal' || (s.webkitTextFillColor !== s.color)) continue;
      if (document.elementsFromPoint(x, y).indexOf(e) < 0) continue;
      const bg = behind(x, y, e); if (!bg) continue;
      const c = contrast(fg, bg); if (c < min) return `"${e.textContent.trim().slice(0, 30)}" has contrast ${c.toFixed(1)}`;
    }
    return null;
  };
  // Theme of the full-width section at a point. Narrower themed components keep their own theme.
  const themeAt = (y, skip) => {
    let e = document.elementsFromPoint(innerWidth / 2, y).find((n) => !skip?.contains(n));
    for (e = e?.closest('[data-theme]'); e && e !== document.documentElement && e !== document.body; e = e.parentElement?.closest('[data-theme]')) {
      if (e.getBoundingClientRect().width >= innerWidth * 0.95 && !(ignore && e.closest(ignore))) return e.dataset.theme;
    }
    return null;
  };
  // Is a solid full-screen layer on top right now? Its colour, or null.
  const cover = () => {
    if (!document.body) return null;
    for (const e of document.body.querySelectorAll('*')) {
      if (e.offsetWidth < innerWidth * 0.95 || e.offsetHeight < innerHeight * 0.95) continue;
      const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] < 230 || !shown(e)) continue;
      let f = e; while (f && getComputedStyle(f).position !== 'fixed') f = f.parentElement; if (!f) continue;
      const old = e.style.pointerEvents; e.style.pointerEvents = 'auto';
      const on = [[0.5, 0.5], [0.05, 0.05], [0.95, 0.95]].every(([a, b]) => e.contains(document.elementFromPoint(innerWidth * a, innerHeight * b)));
      e.style.pointerEvents = old; if (on) return c.slice(0, 3);
    }
    return null;
  };
  const h1Shown = () => { const h = document.querySelector('h1'); return !!h && painted(h) && [...h.children].every((c) => shown(c)); };
  const css = (el) => { const p = []; for (; el && el !== document.documentElement; el = el.parentElement) p.unshift(`${el.tagName.toLowerCase()}:nth-of-type(${[...el.parentElement.children].filter((c) => c.tagName === el.tagName).indexOf(el) + 1})`); return p.join('>'); };
  const met = new Map();
  window.__ma = {
    painted, cover, css,
    state: () => ({ theme: document.documentElement.dataset.theme ?? null, bg: pageBg().slice(0, 3), fg: rgba(getComputedStyle(document.querySelector('h1') ?? document.body).color).slice(0, 3), h1: h1Shown(), cover: !!cover(), y: Math.round(scrollY), title: document.title, h1InView: (() => { const r = document.querySelector('h1')?.getBoundingClientRect(); return !!r && r.bottom > 0 && r.top < innerHeight; })() }),
    colour: () => {
      const out = []; const h = findHeader(); const hr = h?.getBoundingClientRect();
      const up = h && hr.bottom > 4 && shown(h);
      if (up) {
        const under = themeAt(hr.top + hr.height / 2, h);
        if (h.dataset.theme !== undefined && under !== null && h.dataset.theme !== under) out.push(`header theme is "${h.dataset.theme}" over a "${under}" section`);
        const u = unreadable(textEls(h), 2); if (u) out.push(`header text ${u}`);
      }
      const t = unreadable(textEls(document.querySelector('main') ?? document.body).filter((e) => !h?.contains(e)), 1.5); if (t) out.push(`text ${t}`);
      return { out, header: !!h, html: document.documentElement.dataset.theme ?? '', mid: themeAt(innerHeight * 0.55, h) };
    },
    see: () => {
      for (const e of textEls(document.querySelector('main') ?? document.body)) {
        const r = e.getBoundingClientRect(); const y = r.top + r.height / 2;
        if (y < innerHeight * 0.1 || y > innerHeight * 0.9 || r.width < 4 || r.height < 4 || ignored(e)) continue;
        met.set(e, met.get(e) || shown(e));
      }
    },
    reset: () => met.clear(),
    // Text of everything met on the way down, split by whether it was ever visible.
    texts: () => { const o = { shown: [], hidden: [] }; for (const [e, ok] of met) if (e.isConnected) o[ok ? 'shown' : 'hidden'].push(e.textContent.trim().replace(/\s+/g, ' ').slice(0, 80)); return o; },
    unseen: () => [...met].filter(([e, ok]) => !ok && e.isConnected).map(([e]) => e),
    links: () => [...document.querySelectorAll('a[href]')].map((a) => {
      const r = a.getBoundingClientRect(); const u = new URL(a.href, location.href);
      const ok = u.origin === location.origin && r.width > 4 && r.height > 4 && r.right > 0 && r.bottom + scrollY > 0 && a.target !== '_blank' && !a.hasAttribute('download') && !/\.(?!html?$)[a-z0-9]{2,5}$/i.test(u.pathname) && a.getAttribute('href') !== '#';
      return { href: u.href, ok, shared: !!a.closest('header, footer, nav') };
    }).filter((l) => l.ok),
  };
}

const browser = await chromium.launch().catch((e) => die(`Chromium did not start: ${e.message.split('\n')[0]}. Try: npx playwright install chromium`));
const context = async (viewport, extra = {}) => {
  const c = await browser.newContext({ viewport, deviceScaleFactor: 1, ...extra });
  await c.addInitScript(helpers, { header: opt.header, ignore: opt.ignore });
  return c;
};
const open = async (ctx, url, settle = 2200) => {
  const p = await ctx.newPage(); p.errs = [];
  // Leaving a page while its video starts always rejects play(). Nobody sees that.
  p.on('pageerror', (e) => { if (!/play\(\) request was interrupted/.test(e.message)) p.errs.push(e.message.split('\n')[0]); });
  p.status = (await p.goto(url, { waitUntil: 'load', timeout: 45000 }))?.status(); await sleep(settle);
  return p;
};
const scrollTo = async (p, y) => { await p.evaluate((v) => window.scrollTo({ top: v, behavior: 'instant' }), y); await sleep(700); };

const t00 = Date.now(); const step = (m) => console.error(`[${Math.round((Date.now() - t00) / 1000)}s] ${m}`);
// Give a slow loader or transition up to 6 more seconds to leave.
async function uncover(p, ref) {
  for (let i = 0; i < 12 && !ref?.cover && await p.evaluate(() => __ma.cover()).catch(() => null); i++) await sleep(500);
}

// Scroll the whole page and collect the text a visitor would have seen, plus its height.
async function survey(p) {
  await p.evaluate(() => __ma.reset());
  const step = DESKTOP.height * 0.6;
  for (let y = 0; y < await p.evaluate(() => document.documentElement.scrollHeight); y += step) {
    await p.evaluate((v) => window.scrollTo({ top: v, behavior: 'instant' }), y); await sleep(350); await p.evaluate(() => __ma.see());
  }
  for (const h of (await (await p.evaluateHandle(() => __ma.unseen())).getProperties()).values()) {
    await h.asElement()?.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' })).catch(() => {}); await sleep(900); await p.evaluate(() => __ma.see());
  }
  return { ...await p.evaluate(() => __ma.texts()), height: await p.evaluate(() => document.documentElement.scrollHeight) };
}

async function main() {
  fs.mkdirSync(opt.out, { recursive: true });
  // Crawl. Each page's direct load is the reference that click arrivals are compared with.
  const desk = await context(DESKTOP); const pages = new Map(); const queue = [start.href.split('#')[0]]; const queued = new Set(queue.map(where));
  while (queue.length && pages.size < +opt.max) {
    const url = queue.shift(); const p = await open(desk, url).catch((e) => { if (!pages.size) throw e; console.log(`Not audited: ${where(url)} did not load (${e.message.split('\n')[0]})`); });
    if (!p) continue;
    if (!pages.size && p.status >= 400) throw new Error(`${url} answered ${p.status}, so there is nothing to audit (a bot block, a login or a wrong address)`);
    const key = where(p.url());
    if (!pages.has(key)) {
      const pg = { url, ref: await p.evaluate(() => __ma.state()), links: await p.evaluate(() => __ma.links()), errs: p.errs };
      pages.set(key, pg);
      for (const l of pg.links) { const u = l.href.split('#')[0]; if (!queued.has(where(u))) { queued.add(where(u)); queue.push(u); } }
    }
    await p.close();
  }
  if (queue.length) console.log(`Not audited (page limit ${opt.max}): ${queue.map(where).join(', ')}`);

  step(`${pages.size} pages found: ${[...pages.keys()].join(' ')}`);
  if (only.has('colour') || only.has('hidden')) {
    step('scrolling every page');
    const htmlThemes = new Set(); const htmlBad = new Map(); const bad = new Map();
    const add = (m, k, y) => m.set(k, [...(m.get(k) ?? []), y]);
    const report = (m) => { for (const [k, ys] of m) fail('colour', `${k} (at y=${ys.slice(0, 3).join(', ')}${ys.length > 3 ? ` and ${ys.length - 3} more` : ''})`); };
    let sawHeader = false;
    const jobs = [...pages].flatMap(([k, pg]) => [['desktop', DESKTOP], ['phone', PHONE]].map(([n, vp]) => ({ k, pg, n, vp })));
    await pool(jobs, 3, async ({ k, pg, n, vp }) => {
      const ctx = await context(vp); const p = await open(ctx, pg.url); const tag = `${n} ${k}`;
      res.colour.ran++; res.hidden.ran++;
      for (let y = 0; y < await p.evaluate(() => document.documentElement.scrollHeight); y += Math.round(vp.height * 0.6)) {
        await scrollTo(p, y);
        let c = await p.evaluate(() => { __ma.see(); return __ma.colour(); });
        // A second look, so a colour that is still fading is not a failure.
        if (c.out.length || (c.mid !== null && c.mid !== c.html)) { await sleep(900); c = await p.evaluate(() => { __ma.see(); return __ma.colour(); }); }
        sawHeader ||= c.header; htmlThemes.add(c.html);
        for (const m of c.out) add(bad, `${tag}: ${m}`, y);
        if (c.mid !== null && c.mid !== c.html) add(htmlBad, `${tag}: page theme is "${c.html}" but the section is "${c.mid}"`, y);
      }
      for (const h of await p.evaluateHandle(() => __ma.unseen()).then((x) => x.getProperties())) {
        const el = h[1].asElement(); await el.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' })); await sleep(900);
        const t = await el.evaluate((e) => { __ma.see(); return __ma.unseen().includes(e) ? e.textContent.trim().slice(0, 50) : null; });
        if (t) fail('hidden', `${tag}: "${t}" never becomes visible`);
      }
      if (p.errs.length) note('colour', `${tag} threw: ${[...new Set(p.errs)].join(' | ')}`);
      await ctx.close();
    });
    // A page theme that never changes is a site-wide setting, not a scroll theme.
    report(bad); if (htmlThemes.size > 1) report(htmlBad);
    if (!sawHeader) note('colour', 'No fixed or sticky header found, so only page text was checked. Pass --header if there is one.');
  }

  if (only.has('nav') || only.has('hash')) {
    // Two direct visits. Only what both agree on is held against the click, so clocks and random content don't count.
    if (only.has('nav')) {
      step('measuring direct visits');
      await pool([...pages.values()], 3, async (pg) => {
        const seen = [];
        try { for (let i = 0; i < 2; i++) { const ctx = await context(DESKTOP); const p = await open(ctx, pg.url); const s = await p.evaluate(() => __ma.state()); seen.push({ ...await survey(p), title: s.title }); pg.errs.push(...p.errs); await ctx.close(); } } catch (e) { note('nav', `${where(pg.url)}: direct visit failed, so its text was not compared (${e.message.split('\n')[0]})`); return; }
        const [a, b] = seen; const inB = new Set(b.shown);
        pg.direct = { shown: [...new Set(a.shown)].filter((t) => inB.has(t)), title: a.title === b.title ? a.title : null, height: Math.abs(a.height - b.height) <= 20 ? a.height : null };
      });
    }
    const jobs = new Map();
    for (const [k, pg] of pages) for (const l of pg.links) {
      const u = new URL(l.href); if (where(u) === k && !u.hash) continue;
      const id = `${l.shared ? '' : k}>${where(u)}${u.hash}`;
      // A hash landing only proves something from another page, so prefer that source.
      if (!jobs.has(id) || (u.hash && jobs.get(id).from === where(u))) jobs.set(id, { from: k, pg, href: l.href });
    }
    const all = [...jobs.values()].filter((j) => only.has('nav') || new URL(j.href).hash); const curtains = [];
    // Spend the link limit on destinations that have a direct visit to compare with.
    all.sort((a, b) => pages.has(where(b.href)) - pages.has(where(a.href)));
    step(`clicking ${Math.min(all.length, +opt.links)} links`);
    if (all.length > +opt.links) note('nav', `${all.length - opt.links} links not clicked (limit ${opt.links}).`);
    const visit = async ({ from, pg, href }, fail, first) => {
      const u = new URL(href); const to = where(u); const tag = `${from} -> ${to}${u.hash}`; const ref = pages.get(to)?.ref;
      const ctx = await context(DESKTOP);
      try {
        const p = await open(ctx, pg.url, 1500);
        // A menu often holds a hidden copy of the link, and an intro can cover the page, so look for a copy that takes clicks, for a while.
        await p.evaluate(async (h) => {
          for (let i = 0; i < 4; i++) {
            for (const a of [...document.querySelectorAll('a[href]')].filter((x) => x.href === h).slice(0, 5)) {
              a.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); await new Promise((r) => setTimeout(r, 700));
              const r = a.getBoundingClientRect(); const top = r.width > 4 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              if (top && a.contains(top) && __ma.painted(a)) { a.setAttribute('data-ma', ''); return; }
            }
          }
        }, href);
        const before = p.errs.length; const a = p.locator('[data-ma]'); let clicked = true;
        await a.click({ timeout: 4000, noWaitAfter: true }).catch(() => { clicked = false; });
        if (!clicked) { note(u.hash ? 'hash' : 'nav', `${tag}: could not click the link (hidden or covered). Check it by hand.`); return; }
        await p.mouse.move(0, DESKTOP.height / 2);
        let curtain = null; let arrived = 0; const t0 = Date.now();
        while (Date.now() - t0 < 10000 && !(arrived && Date.now() - arrived > 2600)) {
          curtain = await p.evaluate(() => __ma.cover()).catch(() => null) ?? curtain;
          if (!arrived && where(p.url()) === to) arrived = Date.now();
          await sleep(40);
        }
        const at = where(p.url()); await uncover(p, ref); const st = await p.evaluate(() => __ma.state()); const kind = u.hash ? 'hash' : 'nav';
        if (first && (u.hash || ref)) res[kind].ran++;
        if (at !== to) { // a redirect also happens on a direct visit
          const direct = await open(ctx, href, 0); const real = where(direct.url()); await direct.close();
          if (at !== real) { fail(kind, `${tag}: ended on ${at}`); return; }
        }
        if (st.cover && !ref?.cover) fail(kind, `${tag}: a full-screen layer still covers the page`);
        if (u.hash) {
          const r = await p.evaluate((id) => { const e = document.getElementById(id); return e && { top: Math.round(e.getBoundingClientRect().top), end: scrollY + innerHeight >= document.documentElement.scrollHeight - 4 }; }, decodeURIComponent(u.hash.slice(1)));
          if (!r) fail('hash', `${tag}: no element has that id`);
          else if (r.top < -DESKTOP.height * 0.1 || (r.top > DESKTOP.height * 0.35 && !r.end)) fail('hash', `${tag}: landed with the section ${r.top}px from the top`);
        } else if (ref) {
          if (st.y > 50) (st.h1InView || !ref.h1InView ? note : fail)('nav', `${tag}: arrived scrolled to ${st.y}px${ref.h1InView && !st.h1InView ? ', with the h1 off screen' : ''}`);
          if (ref.h1 && !st.h1) fail('nav', `${tag}: the h1 is hidden (it shows on a direct visit)`);
          const off = (x) => st[x].some((v, i) => Math.abs(v - ref[x][i]) > 6);
          if (st.theme !== ref.theme) (off('bg') || (st.h1 && ref.h1 && off('fg')) ? fail : note)('nav', `${tag}: page theme "${st.theme ?? ''}", but "${ref.theme ?? ''}" on a direct visit${off('bg') || (st.h1 && ref.h1 && off('fg')) ? '' : '. The colours match, so visitors may not notice'}`);
          else if (st.h1 && ref.h1 && off('fg')) fail('nav', `${tag}: heading colour rgb(${st.fg}), but rgb(${ref.fg}) on a direct visit`);
          else if (off('bg')) fail('nav', `${tag}: background rgb(${st.bg}), but rgb(${ref.bg}) on a direct visit`);
          if (curtain && first) curtains.push({ tag, curtain, ok: curtain.every((v, i) => Math.abs(v - ref.bg[i]) <= 6), want: ref.bg });
        } else note('nav', `${tag}: destination is past the page limit, so its look was not compared`);
        const direct = !u.hash && pages.get(to)?.direct;
        if (direct) {
          const s = await survey(p); const shown = new Set(s.shown); const hidden = new Set(s.hidden);
          const lost = direct.shown.filter((t) => !shown.has(t)); const stuck = lost.filter((t) => hidden.has(t)); const list = (a) => `${a.slice(0, 3).map((t) => `"${t.slice(0, 50)}"`).join(', ')}${a.length > 3 ? ` and ${a.length - 3} more` : ''}`;
          if (stuck.length) fail('nav', `${tag}: text stays invisible after the click, but shows on refresh: ${list(stuck)}`);
          if (lost.length > stuck.length) fail('nav', `${tag}: text is missing after the click, but shows on refresh: ${list(lost.filter((t) => !hidden.has(t)))}`);
          if (direct.title !== null && st.title !== direct.title) fail('nav', `${tag}: tab title is "${st.title}", but "${direct.title}" on refresh`);
          if (direct.height && Math.abs(s.height - direct.height) > Math.max(300, direct.height * 0.1)) fail('nav', `${tag}: page is ${s.height}px tall, but ${direct.height}px on refresh (often a stale pin or trigger)`);
          const errs = [...new Set(p.errs.slice(before))].filter((e) => !pg.errs.includes(e) && !pages.get(to).errs.includes(e));
          if (errs.length) fail('nav', `${tag}: errors only after the click: ${errs.join(' | ')}`);
        }
        if (at !== from) {
          await p.goBack({ waitUntil: 'commit', timeout: 8000 }).catch(() => {}); await sleep(2600); await uncover(p, pg.ref);
          const b = await p.evaluate(() => ({ ...__ma.state(), bad: __ma.colour().out }));
          if (where(p.url()) !== from) fail(kind, `${tag}: Back went to ${where(p.url())}`);
          else if (b.cover && !pg.ref.cover) fail(kind, `${tag}: after Back a full-screen layer covers the page`);
          else for (const m of b.bad) fail(kind, `${tag}: after Back ${m}`);
        }
      } catch (e) { note(u.hash ? 'hash' : 'nav', `${tag}: not checked, ${e.message.split('\n')[0]}`); } finally { await ctx.close(); }
    };
    const again = [];
    await pool(all.slice(0, +opt.links), 3, async (job) => { const bad = []; await visit(job, (k, m) => bad.push([k, m]), true); if (bad.length) again.push([job, bad]); });
    // A failure counts only if it happens again with nothing else running. Numbers may differ between the two.
    if (again.length) step(`repeating ${again.length} failed links`);
    for (const [job, bad] of again) {
      const twice = new Set(); const id = (m) => m.replace(/\d+/g, '#');
      await visit(job, (k, m) => twice.add(k + id(m)), false);
      for (const [k, m] of bad) (twice.has(k + id(m)) ? fail : note)(k, twice.has(k + id(m)) ? m : `${m} (once, not on a second try)`);
    }
    // Only hold the curtain to the destination colour when the site mostly does that itself.
    const good = curtains.filter((c) => c.ok).length;
    if (good >= 2 && good > curtains.length / 2) curtains.filter((c) => !c.ok).forEach((c) => fail('nav', `${c.tag}: curtain was rgb(${c.curtain}), other curtains match their destination, here rgb(${c.want})`));
    else if (curtains.length) note('nav', `Curtain colours do not follow the destination, so they were not judged: ${[...new Set(curtains.map((c) => `rgb(${c.curtain})`))].join(', ')}`);
  }

  if (only.has('storage')) await pool(pages, 3, async ([k, pg]) => {
    const ctx = await context(DESKTOP);
    await ctx.addInitScript(() => { for (const s of ['localStorage', 'sessionStorage']) Object.defineProperty(window, s, { get() { throw new DOMException('blocked', 'SecurityError'); } }); });
    const p = await open(ctx, pg.url); res.storage.ran++;
    const extra = [...new Set(p.errs)].filter((e) => !pg.errs.includes(e));
    if (extra.length) fail('storage', `${k}: ${extra.join(' | ')}`);
    if (pg.ref.h1 && !(await p.evaluate(() => __ma.state())).h1) fail('storage', `${k}: the h1 is gone`);
    await ctx.close();
  });

  step('timing checks: flicker, LCP');
  // The last two are timing checks, so they run one page at a time.
  if (only.has('flicker')) for (const [k, pg] of pages) await flicker(k, pg);
  if (only.has('lcp')) for (const [k, pg] of pages) await lcp(k, pg);
}

async function flicker(k, pg) {
  const ctx = await context(DESKTOP); const p = await ctx.newPage(); const cdp = await ctx.newCDPSession(p); const frames = [];
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  cdp.on('Page.screencastFrame', (f) => { if (frames.length < 150) frames.push({ t: f.metadata.timestamp * 1000, d: f.data }); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await p.goto(pg.url, { waitUntil: 'commit' }); await sleep(6000);
  await cdp.send('Page.stopScreencast');
  const box = await p.evaluate(() => { const r = document.querySelector('h1')?.getBoundingClientRect(); return r && r.top < innerHeight - 20 && r.width > 4 ? { x: Math.max(0, Math.floor(r.left) - 8), y: Math.max(0, Math.floor(r.top) - 8), w: Math.ceil(r.width) + 16, h: Math.ceil(r.height) + 16 } : null; });
  // The settled page, in case the frame limit was hit before the animation ended.
  const last = (await p.screenshot()).toString('base64'); await ctx.close();
  if (!box || !frames.length) { note('flicker', `${k}: no h1 on the first screen, skipped`); return; }
  const lab = await browser.newPage();
  const m = await lab.evaluate(async ({ frames, last, box }) => {
    const read = async (b64) => {
      const im = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(box.w, box.h).getContext('2d', { willReadFrequently: true }); c.drawImage(im, -box.x, -box.y);
      const d = c.getImageData(0, 0, box.w, box.h).data; const n = d.length / 4; const count = new Map(); let hash = 0;
      for (let i = 0; i < n; i++) { const v = (d[i * 4] >> 3 << 10) | (d[i * 4 + 1] >> 3 << 5) | d[i * 4 + 2] >> 3; count.set(v, (count.get(v) ?? 0) + 1); hash = (hash * 31 + v) | 0; }
      const [bg, share] = [...count].sort((a, b) => b[1] - a[1])[0]; const B = [bg >> 10 << 3, (bg >> 5 & 31) << 3, (bg & 31) << 3];
      const ink = new Uint8Array(n); let sum = 0;
      for (let i = 0; i < n; i++) if (Math.abs(d[i * 4] - B[0]) + Math.abs(d[i * 4 + 1] - B[1]) + Math.abs(d[i * 4 + 2] - B[2]) > 120) { ink[i] = 1; sum++; }
      return { ink, sum, hash, share: share / n };
    };
    const end = await read(last); const out = [];
    for (const f of frames) { const r = await read(f.d); let on = 0; for (let i = 0; i < r.ink.length; i++) on += r.ink[i] & end.ink[i]; out.push({ t: f.t, sum: r.sum, on, hash: r.hash }); }
    return { out, end: end.sum, share: end.share };
  }, { frames, last, box }).finally(() => lab.close());
  if (m.share < 0.5 || m.end < 50) { note('flicker', `${k}: the h1 sits on an image or canvas, skipped. Check it by eye.`); return; }
  res.flicker.ran++;
  const f = m.out; let rise = f.length; while (rise > 0 && f[rise - 1].sum >= m.end * 0.5) rise--;
  const save = (i) => { const n = path.join(opt.out, `flicker${k.replace(/\W+/g, '-')}.png`); fs.writeFileSync(n, Buffer.from(frames[i].d, 'base64')); return n; };
  const flash = f.findIndex((x, i) => i < rise && x.on >= m.end * 0.4 && f.slice(i, rise).some((y) => y.sum < m.end * 0.1));
  if (flash >= 0) { fail('flicker', `${k}: the h1 shows, vanishes, then animates in. Frame: ${save(flash)}`); return; }
  for (let i = 0; i < rise; i++) {
    const x = f[i]; let j = i + 1; while (j < f.length && f[j].hash === x.hash) j++;
    // Still for 120 ms, small, and mostly not where the final text goes: ink peeking out of a mask.
    if (j < f.length && f[j].t - x.t >= 120 && x.sum >= 8 && x.sum < m.end * 0.15 && x.on < x.sum * 0.6) { fail('flicker', `${k}: ${x.sum}px of stray ink in the h1 area for ${Math.round(f[j].t - x.t)} ms before the reveal. Frame: ${save(i)}`); return; }
  }
}

async function lcp(k, pg) {
  const run = async (watch) => {
    const ctx = await context(PHONE, { isMobile: true, hasTouch: true }); const p = await ctx.newPage(); const cdp = await ctx.newCDPSession(p);
    await cdp.send('Network.enable'); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 });
    await ctx.addInitScript((w) => {
      window.__lcp = null; window.__hid = 0; let prev = 0;
      new PerformanceObserver((l) => { const e = l.getEntries().at(-1); window.__lcp = { t: Math.round(e.startTime), el: e.element }; }).observe({ type: 'largest-contentful-paint', buffered: true });
      if (w) requestAnimationFrame(function tick(t) {
        const block = document.querySelector(w.block); const el = document.querySelector(w.el);
        if (prev && block && (!__ma.painted(block) || (el && !__ma.painted(el)))) window.__hid += t - prev;
        prev = t; if (t < w.t) requestAnimationFrame(tick);
      });
    }, watch);
    try {
      await p.goto(pg.url, { waitUntil: 'load', timeout: 60000 }); await sleep(4000);
      return await p.evaluate(() => {
        const { t, el } = window.__lcp ?? {}; if (!el?.isConnected) return { t, hid: Math.round(window.__hid) };
        const block = el.closest('h1,h2,h3,p,li,figure') ?? el;
        return { t, hid: Math.round(window.__hid), el: __ma.css(el), block: __ma.css(block), name: `<${block.tagName.toLowerCase()}${block.className && typeof block.className === 'string' ? ` class="${block.className}"` : ''}> "${(block.textContent.trim() || block.currentSrc || '').slice(0, 50)}"` };
      });
    } finally { await ctx.close(); }
  };
  const a = await run(null); if (!a.t) { note('lcp', `${k}: Chrome reported no LCP`); return; }
  res.lcp.ran++;
  if (!a.el) { note('lcp', `${k}: LCP ${a.t} ms, but its element was removed from the page (a loader?)`); return; }
  const b = await run(a); const line = `${k}: LCP ${a.t} ms is ${a.name}`;
  if (a.t > 2500 && b.hid > 300) fail('lcp', `${line}, kept hidden for ${b.hid} ms after it was in the page`);
  else note('lcp', `${line}${b.hid > 300 ? `, hidden for ${b.hid} ms` : ''}${a.t > 2500 ? '. Slow, but not because it is hidden: look at fonts, images and JS size' : ''}`);
}

let crash = null;
try { await main(); } catch (e) { crash = e; } finally { await browser.close(); }
let bad = false;
for (const [k, name] of Object.entries(CHECKS)) {
  if (!only.has(k)) continue;
  const r = res[k]; bad ||= r.fails.size > 0;
  // A pass that mostly could not be tested must not read as a clean one.
  const missed = [...r.notes].filter((m) => /could not click|not checked,/.test(m)).length;
  console.log(`${r.fails.size ? 'FAIL' : !r.ran ? 'SKIP' : missed > r.ran ? 'PART' : 'PASS'}  ${name} (${r.ran} checked${missed ? `, ${missed} could not be` : ''})`);
  for (const m of r.fails) console.log(`      x ${m}`);
  for (const m of r.notes) console.log(`      - ${m}`);
}
if (crash) die(`The audit stopped early, so the results above are incomplete: ${crash.stack}`);
process.exit(bad ? 1 : 0);
