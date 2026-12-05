import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Run everything offline: mock LLM + mock search, generated guides in a temp folder.
process.env.LLM_PROVIDER = 'mock';
process.env.SEARCH_PROVIDER = 'mock';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pslip-'));

const { generateGuide } = await import('../lib/agent.js');
const { server } = await import('../server.js');

test('curated guides cite only sources they list, and every link is https', () => {
  for (const f of ['google', 'github', 'notion']) {
    const g = JSON.parse(fs.readFileSync(new URL(`../guides/${f}.json`, import.meta.url)));
    const ids = new Set(g.sources.map((s) => s.id));
    for (const list of ['steps', 'requirements', 'gotchas']) {
      for (const c of g[list]) for (const id of c.sources) assert.ok(ids.has(id), `${f}: ${id} in ${list}`);
    }
    for (const u of [...g.sources, ...g.community].map((x) => x.url)) assert.match(u, /^https:\/\//, `${f}: ${u}`);
    assert.ok(g.community.length >= 2, `${f} has developer posts`);
    assert.equal(g.sources[0].url, 'https://docs.composio.dev/docs/custom-app-vs-managed-app');
  }
});

test('mock pipeline runs every stage and the checker catches the planted mistakes', async () => {
  const stages = new Set();
  const g = await generateGuide('Acme', (e) => stages.add(e.stage));
  assert.deepEqual([...stages], ['plan', 'docs', 'probe', 'community', 'write', 'verify']);
  assert.equal(g.meta.demo, true);
  assert.ok(!g.community.some((c) => c.url.includes('made-up')), 'invented link dropped');
  assert.ok(g.requirements.every((r) => r.evidence === 'unverified'), 'unknown source id caught');
  assert.equal(g.steps.find((s) => s.title.startsWith('Wait 3 days')).evidence, 'check');
});

test('HTTP API: list, guide, markdown, live stream', async () => {
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  try {
    const list = await (await fetch(`${base}/api/guides`)).json();
    assert.deepEqual(list.guides.filter((g) => g.kind === 'curated').map((g) => g.slug).sort(), ['github', 'google', 'notion']);
    assert.equal((await fetch(`${base}/api/guides/notion`)).status, 200);
    assert.equal((await fetch(`${base}/api/guides/nope`)).status, 404);
    const md = await (await fetch(`${base}/api/guides/github.md`)).text();
    assert.match(md, /^# GitHub: setting up an OAuth app/);
    assert.match(md, /## What developers say/);
    const sse = await (await fetch(`${base}/api/generate?app=Widgetco`)).text();
    assert.match(sse, /"type":"done","slug":"widgetco"/);
    assert.equal((await fetch(`${base}/api/guides/widgetco`)).status, 200);
    for (const p of ['/', '/g/google', '/research?app=x']) assert.match(await (await fetch(base + p)).text(), /Permission Slip/);
    assert.equal((await fetch(`${base}/..%2Fpackage.json`)).status, 404);
  } finally {
    server.close();
  }
});
