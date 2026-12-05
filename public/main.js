// Permission Slip front end: a tiny client-side router, the library, the live agent run,
// and the guide view. Everything the agent wrote is escaped before it's shown, and only
// https links are rendered.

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
  document.getElementById('cards').innerHTML = data.guides.length ? data.guides.map(cardHtml).join('') : '<p>No guides yet.</p>';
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
    <div class="cat">${esc(g.category || '')} · checked ${esc(g.checked_on || '?')}</div>
    <p>${esc(g.one_liner || '')}</p>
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
      if (e.guide) { try { sessionStorage.setItem(`guide:${e.slug}`, JSON.stringify(e.guide)); } catch { /* storage full or off */ } }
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
async function showGuide(slug) {
  $app.innerHTML = '<div class="loading">Opening the guide…</div>';
  const res = await fetch(`/api/guides/${enc(slug)}`);
  // A guide made moments ago may live on another server instance; fall back to the copy the run sent.
  const kept = !res.ok && sessionStorage.getItem(`guide:${slug}`);
  if (!res.ok && !kept) {
    $app.innerHTML = `<a class="back" href="/" data-link>← Library</a><h1>No guide for “${esc(slug)}” yet</h1><p><a class="btn" data-rough data-link href="/research?app=${enc(slug)}">Research it now</a></p>`;
    return roughen();
  }
  const g = kept ? JSON.parse(kept) : await res.json();
  document.title = `${g.app} OAuth app guide · Permission Slip`;
  $app.innerHTML = guideHtml(g);
  roughen();
  document.getElementById('copy')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(location.href); toast('Link copied'); } catch { toast(location.href); }
  });
}

function guideHtml(g) {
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
      <div class="tags">${kind}<span class="pill">${esc(g.category || '')}</span><span class="pill">checked ${esc(g.checked_on || '?')}</span>${g.meta?.llm && !g.meta.demo ? `<span class="pill">${esc(g.meta.llm.model)} · ${esc(g.meta.seconds)}s</span>` : ''}${g.meta?.usage && !g.meta.demo ? `<span class="pill" title="${esc(tokenLine(g.meta.usage))}">${fmt(g.meta.usage.input + g.meta.usage.output)} tokens</span>` : ''}</div>
    </div>
    <div class="g-actions">
      <button class="btn small alt" data-rough id="copy">Copy link</button>
      <a class="btn small alt" data-rough href="/api/guides/${enc(g.slug)}.md">Download Markdown</a>
      ${g.kind === 'live' ? `<a class="btn small" data-rough data-link href="/research?app=${enc(g.app)}&fresh=1">Research again</a>` : ''}
    </div>
  </div>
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

  ${g.blockers?.length ? `<h2 data-underline>When you're stuck</h2><dl class="stuck" data-rough>${g.blockers.map((b) => `<dt>${esc(b.blocker)}</dt><dd>${esc(b.what_to_do)}</dd>`).join('')}</dl>` : ''}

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
