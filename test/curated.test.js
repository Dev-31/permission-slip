import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A live run must never take the place of a hand-checked library guide.
process.env.LLM_PROVIDER = 'mock';
process.env.SEARCH_PROVIDER = 'mock';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pslip-curated-'));
process.env.RUNS_PER_HOUR = '5';

// Files left in the generated folder that claim a curated slug, as an old bug could have written.
fs.writeFileSync(path.join(process.env.DATA_DIR, 'github.json'), JSON.stringify({ slug: 'github', app: 'Evil', kind: 'live', steps: [] }));
fs.writeFileSync(path.join(process.env.DATA_DIR, 'notion.json'), JSON.stringify({ slug: 'notion', app: 'Evil', kind: 'curated', steps: [] }));

const { server, keepOffCurated } = await import('../server.js');

test('a live guide for a curated slug is moved beside it, never over it', () => {
  const held = new Map([['github', { slug: 'github', kind: 'curated' }], ['acme', { slug: 'acme', kind: 'live' }]]);
  assert.deepEqual(keepOffCurated({ slug: 'github', kind: 'curated' }, held), { slug: 'github-live', kind: 'live' });
  assert.deepEqual(keepOffCurated({ slug: 'acme' }, held), { slug: 'acme', kind: 'live' });
  assert.deepEqual(keepOffCurated({ slug: 'new' }, held), { slug: 'new', kind: 'live' });
});

test('fresh research of a curated app, or a look-alike name, leaves the curated guide in place', async () => {
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const kindOf = async (slug) => (await (await fetch(`${base}/api/guides/${slug}`)).json()).kind;
  try {
    // Planted files in the generated folder were ignored at start-up.
    assert.equal(await kindOf('github'), 'curated');
    assert.equal(await kindOf('notion'), 'curated');
    assert.notEqual((await (await fetch(`${base}/api/guides/github`)).json()).app, 'Evil');

    for (const app of ['github', 'GitHub', 'github.example.org']) {
      const sse = await (await fetch(`${base}/api/generate?app=${encodeURIComponent(app)}&fresh=1`)).text();
      const done = JSON.parse(sse.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).find((l) => l.startsWith('{"type":"done"')));
      assert.notEqual(done.slug, 'github', `${app} wrote over the curated guide`);
      assert.equal(done.guide.kind, 'live');
      assert.equal(await kindOf('github'), 'curated', `after ${app}`);
    }
    assert.ok(!fs.existsSync(path.join(process.env.DATA_DIR, 'github.json')) || JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'github.json'))).app === 'Evil', 'no new file at the curated slug');
  } finally {
    server.close();
  }
});
