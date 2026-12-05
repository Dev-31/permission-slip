// Permission Slip front end: a tiny client-side router, the library, the live agent run,
// and the guide view. Everything the agent wrote is escaped before it's shown, and only
// https links are rendered.

import { diffGuides } from './diff.js';
import { packGuide, unpackGuide } from './share.js';
import { toMarkdown } from './markdown.js';

const $app = document.getElementById('app');
const STAGES = [
  ['plan', 'Figure out the app'],
  ['docs', 'Read the official docs'],
  ['probe', 'Try the real endpoints'],
  ['community', 'Check what developers say'],
  ['write', 'Write the guide'],
  ['verify', 'Check every claim'],
];
const KIND_LABEL = { reddit: 'Reddit', stackoverflow: 'Stack Overflow', github: 'GitHub', hackernews: 'Hacker News', x: 'X', forum: 'Forum' };
const INFORMS = { 'approval-time': 'informs the approval estimate', gotcha: 'informs a gotcha', setup: 'informs setup' };
let current = null; // open EventSource

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https:\/\//i.test(u || '') ? esc(u) : '#');
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const enc = encodeURIComponent;
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
// "3,120 tokens in · 1,840 out · 2 model calls (of a 40,000 budget)"
const tokenLine = (u) => `${fmt(u.input)} tokens in · ${fmt(u.output)} out · ${fmt(u.calls)} model call${u.calls === 1 ? '' : 's'}${u.budget ? ` (budget ${fmt(u.budget)})` : ''}`;

// Guides you opened are kept in this browser, so you can come back weeks later, see the version you
// read and recheck it (agent guides on the server are only kept for a while).
const KEEP = 30;
const local = {
  get(slug) { try { return JSON.parse(localStorage.getItem(`guide:${slug}`)); } catch { return null; } },
  put(g) {
    try {
      localStorage.setItem(`guide:${g.slug}`, JSON.stringify(g));
      const order = [g.slug, ...JSON.parse(localStorage.getItem('guides') || '[]').filter((x) => x !== g.slug)];
      for (const old of order.slice(KEEP)) localStorage.removeItem(`guide:${old}`);
      localStorage.setItem('guides', JSON.stringify(order.slice(0, KEEP)));
    } catch { /* storage full or off */ }
  },
  all() { try { return JSON.parse(localStorage.getItem('guides') || '[]').map((s) => local.get(s)).filter(Boolean); } catch { return []; } },
};
const daysAgo = (d) => {
  const n = Math.floor((Date.now() - Date.parse(d)) / 864e5);
  return Number.isNaN(n) ? '' : n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`;
};

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 1800);
}

function seedOf(str) {
  let h = 7;
  for (const c of str) h = (h * 31 + c.charCodeAt(0)) % 2147483647;
  return h || 1;
}

// Draw a hand-drawn box behind every [data-rough] element.
function roughen(root = document) {
  if (!window.rough) return;
  // Draw the inner doodles first, since they change the size of the boxes around them.
  root.querySelectorAll('[data-meter]').forEach(drawMeter);
  root.querySelectorAll('[data-check]').forEach(drawCheckbox);
  root.querySelectorAll('[data-rough]').forEach((el, i) => {
    el.querySelector(':scope > svg.rough')?.remove();
    if (!el.dataset.fill) {
      const bg = getComputedStyle(el).backgroundColor;
      el.dataset.fill = bg && bg !== 'rgba(0, 0, 0, 0)' ? bg : 'none';
      el.style.background = 'transparent';
      el.style.boxShadow = 'none';
    }
    const w = el.offsetWidth, h = el.offsetHeight;
    if (!w || !h) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('rough');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const rc = rough.svg(svg);
    const fill = el.dataset.fill === 'none' ? undefined : el.dataset.fill;
    const seed = seedOf((el.className || '') + i);
    const node = el.dataset.rough === 'ellipse'
      ? rc.ellipse(w / 2, h / 2, w - 4, h - 4, { roughness: 1.4, strokeWidth: 2, fill, fillStyle: 'solid', seed })
      : rc.rectangle(3, 3, w - 6, h - 6, { roughness: el.dataset.rough === 'soft' ? 0.9 : 1.5, bowing: 1.2, strokeWidth: 2.2, stroke: '#2b2b2b', fill, fillStyle: 'solid', seed });
    svg.append(node);
    el.prepend(svg);
  });
  root.querySelectorAll('[data-underline]').forEach(drawUnderline);
}

function drawMeter(el) {
  const n = Number(el.dataset.meter) || 0;
  el.innerHTML = '';
  for (let i = 1; i <= 5; i++) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const rc = rough.svg(svg);
    const color = n >= 4 ? '#e5484d' : n === 3 ? '#f59e0b' : '#22a06b';
    svg.append(rc.circle(12, 12, 18, { roughness: 1.2, strokeWidth: 1.8, fill: i <= n ? color : undefined, fillStyle: 'hachure', hachureGap: 3, fillWeight: 1.6, seed: i * 13 + n }));
    el.append(svg);
  }
  const lbl = document.createElement('span');
  lbl.className = 'lbl';
  lbl.textContent = el.dataset.label || '';
  if (lbl.textContent) el.append(lbl);
}

function drawCheckbox(el) {
  const state = el.dataset.check;
  el.innerHTML = '';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 26 26');
  svg.classList.add('box');
  const rc = rough.svg(svg);
  svg.append(rc.rectangle(3, 3, 20, 20, { roughness: 1.3, strokeWidth: 2, seed: 5 }));
  if (state === 'done') svg.append(rc.linearPath([[6, 13], [11, 19], [22, 4]], { stroke: '#22a06b', strokeWidth: 3, roughness: 1, seed: 9 }));
  if (state === 'active') svg.append(rc.circle(13, 13, 7, { fill: '#f59e0b', fillStyle: 'solid', stroke: 'none', seed: 3 }));
  el.append(svg);
}

function drawUnderline(el) {
  el.querySelector(':scope > svg.ul')?.remove();
  const w = el.offsetWidth;
  if (!w) return;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('ul');
  svg.setAttribute('viewBox', `0 0 ${w} 12`);
  Object.assign(svg.style, { display: 'block', width: `${w}px`, height: '12px', marginTop: '-4px' });
  svg.append(rough.svg(svg).line(2, 6, w - 2, 5, { stroke: el.dataset.underline || '#e5484d', strokeWidth: 3, roughness: 1.8, seed: 4 }));
  el.append(svg);
}

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => roughen(), 150);
});

// ---------- router ----------
function go(path) {
  history.pushState({}, '', path);
  route();
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (a && !e.metaKey && !e.ctrlKey && a.origin === location.origin) {
    e.preventDefault();
    go(a.pathname + a.search);
  }
});
window.addEventListener('popstate', route);

function route() {
  current?.close();
  current = null;
  const p = location.pathname;
  window.scrollTo(0, 0);
  if (p.startsWith('/g/')) return showGuide(decodeURIComponent(p.slice(3)));
  if (p === '/research') {
    const qs = new URLSearchParams(location.search);
    return showHome(qs.get('app'), qs.get('fresh') === '1');
  }
  return showHome();
}

// ---------- home ----------
async function showHome(runApp, fresh = false) {
  $app.innerHTML = `
    <section class="hero">
      <h1>How long until your agent can <span class="hl">connect to it</span>?</h1>
      <p class="lead">Type an app. An agent reads the provider's docs, tries the real OAuth endpoints, checks what developers say, then writes you a guide that marks what's tested, sourced or unverified.</p>
      <form class="ask" id="ask">
        <label class="field" data-rough><input id="q" name="app" autocomplete="off" placeholder="App name or website, e.g. Linear or hubspot.com" maxlength="120" aria-label="App name or website" /></label>
        <button class="btn" data-rough type="submit">Research it</button>
      </form>
      <div class="try">Try: <button data-try="Linear">Linear</button><button data-try="HubSpot">HubSpot</button><button data-try="Zoom">Zoom</button><button data-try="https://www.xero.com">xero.com</button></div>
      <div id="mode"></div>
    </section>
    <div id="run"></div>
    <section>
      <div class="lib-head"><h2 data-underline="#4aa3df">The library</h2><span class="muted small">Curated guides were checked by hand. Agent guides were researched live.</span></div>
      <div class="cards" id="cards"><div class="loading">Fetching guides…</div></div>
    </section>`;
  const form = document.getElementById('ask');
  const q = document.getElementById('q');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (q.value.trim()) go(`/research?app=${enc(q.value.trim())}`);
  });
  document.querySelectorAll('[data-try]').forEach((b) => b.addEventListener('click', () => go(`/research?app=${enc(b.dataset.try)}`)));
  roughen();

  const data = await fetch('/api/guides').then((r) => r.json()).catch(() => ({ guides: [] }));
  if (data.llm?.provider === 'mock') {
    document.getElementById('mode').innerHTML = `<span class="mode-note">Demo mode: no AI model key is set (search needs none), so new guides are placeholders. The curated guides below are real.</span>`;
  }
  const onServer = new Set(data.guides.map((g) => g.slug));
  const mine = local.all().filter((g) => !onServer.has(g.slug)).map((g) => ({
    slug: g.slug, app: g.app, category: g.category, kind: g.kind, demo: !!g.meta?.demo, checked_on: g.checked_on,
    difficulty: g.summary?.difficulty, difficulty_label: g.summary?.difficulty_label, one_liner: g.summary?.one_liner,
    time_to_production: g.summary?.time_to_production, approval: g.summary?.approval?.needed, community: (g.community || []).length,
    auth: g.auth, site_warning: g.site_warning,
  }));
  const all = [...data.guides, ...mine];
  document.getElementById('cards').innerHTML = all.length ? all.map(cardHtml).join('') : '<p>No guides yet.</p>';
  roughen();

  if (runApp) {
    q.value = runApp;
    runAgent(runApp, fresh);
  }
}

function cardHtml(g) {
  const kind = g.demo ? '<span class="pill demo">demo</span>' : g.kind === 'curated' ? '<span class="pill curated">checked by hand</span>' : '<span class="pill live">agent researched</span>';
  const approval = { yes: 'review needed', no: 'no review', depends: 'review depends on scopes' }[g.approval] || 'review unknown';
  return `<a class="card" data-rough data-link href="/g/${enc(g.slug)}">
    <h3>${esc(g.app)}</h3>
    <div class="cat">${esc(g.category || '')} · checked ${esc(g.checked_on || '?')}${g.auth && AUTH[g.auth] ? ` · ${esc(AUTH[g.auth][0])}` : ''}</div>
    <p>${esc(g.one_liner || '')}</p>
    ${g.site_warning ? '<div class="small warn-line">⚠ sources may be about a related product</div>' : ''}
    <div class="row"><span class="meter" data-meter="${Number(g.difficulty) || 0}" data-label="${esc(g.difficulty_label || '')}"></span><span class="pill ${esc(g.approval || '')}">${approval}</span></div>
    <div class="row" style="margin-top:10px"><span>${esc(g.time_to_production || '')}</span>${kind}</div>
    <div class="row small muted" style="margin-top:6px">${g.community} developer post${g.community === 1 ? '' : 's'} linked</div>
  </a>`;
}

// ---------- live agent ----------
function runAgent(app, fresh = false) {
  const box = document.getElementById('run');
  const state = Object.fromEntries(STAGES.map(([k]) => [k, { status: 'pending', lines: [] }]));
  let usage = null;
  const render = (err) => {
    box.innerHTML = `<div class="run" data-rough>
      <h3>Researching “${esc(app)}”</h3>
      ${STAGES.map(([k, name]) => {
        const s = state[k];
        return `<div class="stage ${s.status}"><span data-check="${s.status}"></span><span class="name">${name}</span>${s.lines.length ? `<ul>${s.lines.map((l) => `<li class="${l.warn ? 'warn' : ''}">${esc(l.msg)}${l.url ? ` <a href="${safeUrl(l.url)}" target="_blank" rel="noopener">${esc(host(l.url))}</a>` : ''}</li>`).join('')}</ul>` : ''}</div>`;
      }).join('')}
      ${usage ? `<div class="tokens">${tokenLine(usage)}</div>` : ''}
      ${err ? `<div class="err">${esc(err)} <button class="btn small alt" id="retry">Try again</button></div>` : ''}
    </div>`;
    roughen(box);
    box.querySelector('#retry')?.addEventListener('click', () => runAgent(app, fresh));
  };
  render();
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });

  current?.close();
  const es = new EventSource(`/api/generate?app=${enc(app)}${fresh ? '&fresh=1' : ''}`);
  current = es;
  es.onmessage = (ev) => {
    const e = JSON.parse(ev.data);
    if (e.type === 'step') {
      const idx = STAGES.findIndex(([k]) => k === e.stage);
      STAGES.slice(0, idx).forEach(([k]) => { state[k].status = 'done'; });
      const s = state[e.stage];
      if (!s) return;
      s.status = e.done ? 'done' : 'active';
      if (!e.done || s.lines.length < 6) s.lines.push(e);
      if (s.lines.length > 8) s.lines.splice(1, 1);
      render();
    } else if (e.type === 'usage') {
      usage = e.usage;
      render();
    } else if (e.type === 'done') {
      es.close();
      if (e.guide) {
        try { sessionStorage.setItem(`guide:${e.slug}`, JSON.stringify(e.guide)); } catch { /* storage full or off */ }
        if (e.guide.kind === 'live' && !e.guide.meta?.demo) local.put(e.guide);
      }
      go(`/g/${enc(e.slug)}`);
    } else if (e.type === 'error') {
      es.close();
      render(e.msg);
    }
  };
  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED) return;
    es.close();
    render('Lost the connection to the agent.');
  };
}

// ---------- guide ----------
async function showGuide(slug, given = null, diff = null) {
  if (given) return renderGuide(given, diff);
  $app.innerHTML = '<div class="loading">Opening the guide…</div>';
  // A shared link carries the guide itself after #guide=, so it opens on any device.
  const packed = location.hash.startsWith('#guide=') ? location.hash.slice(7) : '';
  if (packed) {
    const shared = await unpackGuide(packed, slug);
    if (shared) return renderGuide(shared, null, { shared: true });
  }
  const res = await fetch(`/api/guides/${enc(slug)}`).catch(() => ({ ok: false }));
  const fromServer = res.ok ? await res.json().catch(() => null) : null;
  // Agent guides live on one server instance for a while only, so the page that just made a guide,
  // or a visit weeks later, can land where it isn't. Use the newest copy we have: the server's, the
  // one the run sent to this tab, or the one kept in this browser.
  const copies = [fromServer, JSON.parse(sessionStorage.getItem(`guide:${slug}`) || 'null'), local.get(slug)].filter(Boolean);
  const g = copies.sort((a, b) => stamp(b) - stamp(a))[0];
  if (!g) {
    $app.innerHTML = `<a class="back" href="/" data-link>← Library</a><h1>No guide for “${esc(slug)}” here</h1><p class="muted">Agent guides are kept for a while on the server and in the browser that made or opened them. This one isn't in either, so research it again.</p><p><a class="btn" data-rough data-link href="/research?app=${enc(slug)}">Research it now</a></p>`;
    return roughen();
  }
  renderGuide(g);
}

const stamp = (g) => Date.parse(g.rechecked_at || g.generated_at || g.checked_on || 0) || 0;

function renderGuide(g, diff = null, { shared = false } = {}) {
  document.title = `${g.app} OAuth app guide · Permission Slip`;
  // A guide from someone else's link is shown, never kept: it may not be what this site wrote.
  if (!shared && ((g.kind === 'live' && !g.meta?.demo) || g.recheck)) local.put(g);
  $app.innerHTML = guideHtml(g, diff, shared);
  roughen();
  document.getElementById('recheck')?.addEventListener('click', () => runRecheck(g));
  document.getElementById('copy')?.addEventListener('click', async () => {
    // Library guides live on the server, so their plain link works anywhere. Agent guides and
    // rechecked copies may not be on the server that answers, so the link carries the guide.
    const own = g.kind === 'curated' && !g.recheck;
    const url = own ? `${location.origin}/g/${enc(g.slug)}` : `${location.origin}/g/${enc(g.slug)}#guide=${await packGuide(g)}`;
    try { await navigator.clipboard.writeText(url); toast(own ? 'Link copied' : 'Link copied. The guide travels inside it.'); } catch { toast('Copy failed. Select the address bar instead.'); history.replaceState(null, '', url); }
  });
  document.getElementById('md')?.addEventListener('click', (e) => {
    e.preventDefault();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([toMarkdown(g)], { type: 'text/markdown' }));
    a.download = `${g.slug}-oauth-guide.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
}

// Recheck: send the guide being shown; the server reloads its sources and only spends tokens on
// pages that changed. The reply streams as Server-Sent Events over a POST.
async function runRecheck(g) {
  const box = document.getElementById('recheck-run');
  const steps = [];
  let usage = null;
  const render = (err) => {
    box.innerHTML = `<div class="run" data-rough><h3>Rechecking ${esc(g.app)}</h3><ul>${steps.map((l) => `<li class="${l.warn ? 'warn' : ''}">${esc(l.msg)}</li>`).join('')}</ul>${usage ? `<div class="tokens">${tokenLine(usage)}</div>` : ''}${err ? `<div class="err">${esc(err)}</div>` : ''}</div>`;
    roughen(box);
  };
  document.getElementById('recheck').disabled = true;
  steps.push({ msg: 'Reloading the pages this guide cites…' });
  render();
  try {
    const res = await fetch('/api/recheck', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug: g.slug, guide: g }) });
    if (!res.ok || !res.body) {
      const j = await res.json().catch(() => ({}));
      return render(j.error || `The recheck failed (HTTP ${res.status}).`);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (!chunk.startsWith('data: ')) continue;
        const e = JSON.parse(chunk.slice(6));
        if (e.type === 'step') { steps.push(e); render(); }
        else if (e.type === 'usage') { usage = e.usage; render(); }
        else if (e.type === 'error') return render(e.msg);
        else if (e.type === 'done') {
          local.put(e.guide);
          try { sessionStorage.setItem(`guide:${e.slug}`, JSON.stringify(e.guide)); } catch { /* ignore */ }
          return renderGuide(e.guide, diffGuides(g, e.guide));
        }
      }
    }
    render('Lost the connection during the recheck.');
  } catch {
    render('Lost the connection during the recheck.');
  } finally {
    const b = document.getElementById('recheck');
    if (b) b.disabled = false;
  }
}

function diffHtml(d, r = {}) {
  const total = d.added.length + d.changed.length + d.removed.length;
  const since = d.since ? ` since ${esc(d.since)}` : '';
  const cost = r.usage ? (r.usage.calls ? `${fmt(r.usage.calls)} model call${r.usage.calls === 1 ? '' : 's'}, ${fmt(r.usage.input + r.usage.output)} tokens` : 'No model calls') : '';
  const pages = r.pages != null ? `${r.pages} page${r.pages === 1 ? '' : 's'} reloaded: ${r.unchanged} unchanged, ${r.changed?.length || 0} changed${r.failed?.length ? `, ${r.failed.length} didn't load` : ''}. ${cost}.` : '';
  const note = r.note && !/^No changes since/.test(r.note) ? r.note : '';
  const foot = `${note ? `<div class="small">${esc(note)}</div>` : ''}${pages ? `<div class="small muted">${esc(pages)}</div>` : ''}`;
  if (!total) return `<div class="diff" data-rough><b>Rechecked just now. Nothing changed${since}.</b>${foot}</div>`;
  const li = (x, cls) => `<li class="${cls}"><span class="what">${esc(x.what)}</span> ${x.url ? `<a href="${safeUrl(x.url)}" target="_blank" rel="noopener">${esc(x.text)}</a>` : esc(x.text)}</li>`;
  return `<div class="diff" data-rough>
    <b>Rechecked just now: ${total} change${total === 1 ? '' : 's'}${since}.</b>${foot}
    <ul class="plain">
      ${d.changed.map((x) => `<li class="chg"><span class="what">${esc(x.what)}</span> <s>${esc(x.before)}</s> → ${esc(x.after)}</li>`).join('')}
      ${d.added.map((x) => li(x, 'add')).join('')}
      ${d.removed.map((x) => li(x, 'del')).join('')}
    </ul>
  </div>`;
}

const AUTH = { oauth: ['OAuth app', 'Users connect through an OAuth consent screen; you register an app.'], api_key: ['API key', 'Access is a key you create; no OAuth app or review.'], none: ['No auth', 'Public access, nothing to register.'], mixed: ['OAuth + API key', 'Both exist; pick by use case.'] };
const authPill = (a) => (AUTH[a] ? `<span class="pill auth ${esc(a)}" title="${esc(AUTH[a][1])}">access: ${esc(AUTH[a][0])}</span>` : '');

function guideHtml(g, diff = null, shared = false) {
  const s = g.summary || {};
  const a = s.approval || {};
  const src = Object.fromEntries((g.sources || []).map((x) => [x.id, x]));
  for (const c of g.community || []) if (c.id && !src[c.id]) src[c.id] = { url: c.url, title: c.title };
  const chips = (ids = []) => ids.filter((id) => src[id]).map((id) => `<a class="chip" href="${safeUrl(src[id].url)}" target="_blank" rel="noopener" title="${esc(src[id].title)}">${esc(id)}</a>`).join(' ');
  const ev = (c) => (c.evidence ? `<span class="ev ${esc(c.evidence)}">${{ tested: 'tested', sourced: 'sourced', reported: 'developer reports', check: 'check this', unverified: 'unverified' }[c.evidence] || esc(c.evidence)}</span>` : '');
  const kind = g.meta?.demo ? '<span class="pill demo">demo data</span>' : g.kind === 'curated' ? '<span class="pill curated">checked by hand</span>' : '<span class="pill live">agent researched</span>';
  const approvalWord = { yes: 'Yes', no: 'No', depends: 'Depends' }[a.needed] || '?';
  const who = (w) => `<span class="who ${esc(w)}">${{ agent: 'agent can do', you: 'you', both: 'agent + you' }[w] || esc(w)}</span>`;
  const ev2 = g.evidence || {};
  const tested = (ev2.tested || []).map((t) => (typeof t === 'string' ? esc(t) : `${esc(t.what)}: ${esc(t.result)} <a class="chip" href="${safeUrl(t.url)}" target="_blank" rel="noopener">${esc(host(t.url))}</a>`));
  const name = g.app.replace(/\s*\(.*\)$/, '');

  return `
  <a class="back" href="/" data-link>← Library</a>
  <div class="g-head">
    <div>
      <h1 data-underline>${esc(g.app)}</h1>
      <div class="tags">${kind}<span class="pill">${esc(g.category || '')}</span><span class="pill">checked ${esc(g.checked_on || '?')}</span>${authPill(g.auth)}${g.recheck?.rewritten && g.kind === 'curated' ? '<span class="pill live">updated by recheck</span>' : ''}${g.meta?.llm && !g.meta.demo ? `<span class="pill">${esc(g.meta.llm.model)} · ${esc(g.meta.seconds)}s</span>` : ''}${g.meta?.usage && !g.meta.demo ? `<span class="pill" title="${esc(tokenLine(g.meta.usage))}">${fmt(g.meta.usage.input + g.meta.usage.output)} tokens</span>` : ''}</div>
    </div>
    <div class="g-actions">
      <button class="btn small alt" data-rough id="copy">Copy link</button>
      <a class="btn small alt" data-rough id="md" href="/api/guides/${enc(g.slug)}.md">Download Markdown</a>
      ${g.meta?.demo ? '' : `<button class="btn small" data-rough id="recheck" title="Reload this guide's sources and update only what changed">Recheck</button>`}
      ${g.kind === 'live' && !g.meta?.demo ? `<a class="btn small alt" data-rough data-link href="/research?app=${enc(g.app)}&fresh=1" title="New search, new developer posts, new guide">Research from scratch</a>` : ''}
    </div>
  </div>
  ${diff ? '' : `<div class="muted small">Last checked ${esc(daysAgo(g.rechecked_at || g.generated_at || g.checked_on) || g.checked_on || '?')}. Recheck reloads the pages this guide cites and only asks the AI about pages that changed.</div>`}
  <div id="recheck-run"></div>
  ${diff ? diffHtml(diff, g.recheck) : ''}
  ${shared ? '<div class="site-warning" data-rough><b>Opened from a shared link.</b> This guide came inside the link, not from this site, so anyone could have edited it. Press Recheck to check it against its sources before you rely on it.</div>' : ''}
  ${g.site_warning ? `<div class="site-warning" data-rough><b>Check the sources.</b> ${esc(g.site_warning)}</div>` : ''}
  ${g.meta?.demo ? '<div class="demo-banner" data-rough>Demo mode: no AI model key was set, so this is placeholder data that shows how the pipeline and checks work. It is not research.</div>' : ''}
  <p class="oneliner">${esc(s.one_liner)}</p>

  <div class="stats">
    <div class="stat" data-rough><div class="k">Difficulty</div><div class="v"><span class="meter" data-meter="${Number(s.difficulty) || 0}" data-label="${esc(s.difficulty_label)}"></span></div><div class="s">${esc(s.difficulty_reason)}</div></div>
    <div class="stat" data-rough><div class="k">First test call</div><div class="v">${esc(s.time_to_first_test)}</div></div>
    <div class="stat" data-rough><div class="k">Ready for real users</div><div class="v">${esc(s.time_to_production)}</div></div>
    <div class="stat" data-rough><div class="k">Provider review?</div><div class="v">${approvalWord}</div><div class="s">${esc(a.wait)}<br><b>Confidence: ${esc(a.confidence || '?')}.</b> ${esc(a.basis)}</div></div>
  </div>

  <div class="sticky"><b>Start here</b>${esc(s.start_here)}</div>

  ${g.paths?.length ? `<h2 data-underline="#4aa3df">Pick your path</h2><div class="paths">${g.paths.map((p) => `<div class="path" data-rough><b>${esc(p.name)}</b><div>${esc(p.when)}</div><div class="muted small">${esc(p.effort)}</div></div>`).join('')}</div>` : ''}

  <h2 data-underline="#4aa3df">Steps</h2>
  <ol class="steps">${(g.steps || []).map((st) => `<li><div><div class="step-title">${esc(st.title)}</div><div>${esc(st.detail)}</div><div class="step-meta">${who(st.who)}<span>⏱ ${esc(st.time || '?')}</span>${chips(st.sources)}${ev(st)}</div></div></li>`).join('')}</ol>

  ${g.requirements?.length ? `<h2 data-underline="#4aa3df">What you need</h2><ul class="plain">${g.requirements.map((r) => `<li>${esc(r.text)} ${chips(r.sources)} ${ev(r)}</li>`).join('')}</ul>` : ''}

  ${g.gotchas?.length ? `<h2 data-underline>Gotchas</h2><div class="gotchas">${g.gotchas.map((x) => `<div class="gotcha ${esc(x.severity)}" data-rough><span class="sev">${esc(x.severity)}</span><b>${esc(x.title)}</b>${esc(x.detail)}<div class="step-meta">${chips(x.sources)}${ev(x)}</div></div>`).join('')}</div>` : ''}

  ${g.blockers?.length ? `<h2 data-underline>When you're stuck</h2><dl class="stuck" data-rough>${g.blockers.map((b) => `<dt>${esc(b.blocker)}</dt><dd>${esc(b.what_to_do)} ${chips(b.sources)} ${ev(b)}</dd>`).join('')}</dl>` : ''}

  ${g.agent_vs_you ? `<h2 data-underline="#8b5cf6">What an agent can do, and where you take over</h2><div class="two">
    <div class="col" data-rough><h3>An agent can</h3><ul class="plain">${(g.agent_vs_you.agent || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
    <div class="col" data-rough><h3>Only you can</h3><ul class="plain">${(g.agent_vs_you.you || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div></div>` : ''}

  ${g.composio ? `<h2 data-underline="#22a06b">Do I need my own app yet?</h2>
    <div class="composio" data-rough>
      <div class="muted small">Composio's managed app works until one of these applies. ${chips(g.composio.sources)}</div>
      <div class="checks">${(g.composio.own_app_checks || []).map((c) => `<div class="check"><span class="stamp ${esc(c.applies)}">${esc(c.applies)}</span><div><b>${esc(c.signal)}</b><div class="small">${esc(c.note)}</div></div></div>`).join('')}</div>
      ${g.composio.switching?.length ? `<h3>Switching from Composio's shared app</h3><ol>${g.composio.switching.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}
    </div>` : ''}

  <h2 data-underline="#ff7a45">What developers say</h2>
  ${g.community?.length ? `<div class="voices">${g.community.map((c) => `<div class="voice" data-rough>
      <div class="src"><span class="kind ${esc(c.kind)}">${esc(KIND_LABEL[c.kind] || c.kind)}</span><span class="muted">${esc(c.date || 'date unknown')}</span></div>
      <div class="t">${esc(c.title)}</div>
      <q>${esc(c.summary)}</q>
      <div class="foot2"><span class="informs">${esc(INFORMS[c.informs] || '')}</span><a class="btn small alt" data-rough href="${safeUrl(c.url)}" target="_blank" rel="noopener">Open the thread ↗</a></div>
    </div>`).join('')}</div>` : '<div class="empty-voices" data-rough>No developer threads turned up for this app. Use the searches below to look yourself.</div>'}
  <div class="dig">Dig further:
    <a href="https://www.reddit.com/search/?q=${enc(`${name} OAuth app review`)}" target="_blank" rel="noopener">Reddit ↗</a>
    <a href="https://hn.algolia.com/?query=${enc(`${name} OAuth`)}" target="_blank" rel="noopener">Hacker News ↗</a>
    <a href="https://stackoverflow.com/search?q=${enc(`${name} OAuth`)}" target="_blank" rel="noopener">Stack Overflow ↗</a>
    <a href="https://github.com/search?type=issues&q=${enc(`${name} OAuth app approval`)}" target="_blank" rel="noopener">GitHub issues ↗</a>
    <a href="https://x.com/search?q=${enc(`${name} OAuth verification`)}" target="_blank" rel="noopener">X ↗</a>
  </div>

  <h2 data-underline="#4aa3df">How sure is this?</h2>
  <div class="evidence">
    <div class="col" data-rough><h3><span class="ev tested">tested</span> Tried for real</h3>${tested.length ? `<ul class="plain">${tested.map((t) => `<li>${t}</li>`).join('')}</ul>` : '<p class="muted">Nothing tested live for this guide.</p>'}</div>
    <div class="col" data-rough><h3><span class="ev check">corrected</span> Common advice that's wrong</h3>${ev2.corrected?.length ? `<ul class="plain">${ev2.corrected.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p class="muted">No corrections.</p>'}</div>
    <div class="col" data-rough><h3><span class="ev unverified">unverified</span> Couldn't confirm</h3>${ev2.unverified?.length ? `<ul class="plain">${ev2.unverified.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p class="muted">Every claim has a source.</p>'}</div>
  </div>
  ${g.verifier_notes?.length ? `<details class="small" style="margin-top:14px"><summary>What the checker removed (${g.verifier_notes.length})</summary><ul>${g.verifier_notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>` : ''}

  <h2 data-underline="#4aa3df">Sources</h2>
  <ul class="sources">${(g.sources || []).map((x) => `<li><b>${esc(x.id)}</b> <a href="${safeUrl(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a> <span class="muted small">${esc(host(x.url))}${x.accessed ? `, read ${esc(x.accessed)}` : ''}${x.snippetOnly ? ', search snippet only' : ''}</span></li>`).join('')}</ul>`;
}

route();
