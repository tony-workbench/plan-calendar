import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { route } from '../src/ask/routes.mjs';
import { STEPS } from '../site/tour-steps.mjs';

const root = new URL('..', import.meta.url).pathname;

test('the browser copy of the routes uses no Node APIs', () => {
  execFileSync(process.execPath, [join(root, 'scripts/build-site.mjs')], { stdio: 'pipe' });
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const modules = walk(join(root, '_site')).filter((f) => f.endsWith('.mjs'));
  assert.ok(modules.some((f) => f.endsWith('src/ask/routes.mjs')));
  for (const f of modules) assert.doesNotMatch(readFileSync(f, 'utf8'), /from 'node:|\bprocess\.env\b(?!\s*\?)/, f);
  const page = readFileSync(join(root, '_site/live/index.html'), 'utf8');
  assert.match(page, /src="local-api\.mjs"[^]*src="tour\.mjs"[^]*src="ask\.js"/);
  assert.ok(existsSync(join(root, '_site/live/model-replies.json')));
});

test('each public page has its own title, description, address and share picture', () => {
  const pages = ['_site/index.html', '_site/live/index.html'].map((f) => {
    const text = readFileSync(join(root, f), 'utf8');
    const tag = (re) => text.match(re)?.[1];
    const url = tag(/<link rel="canonical" href="([^"]+)"/);
    assert.equal(tag(/property="og:url" content="([^"]+)"/), url, f);
    const image = tag(/property="og:image" content="https:\/\/tony-workbench\.github\.io\/plan-calendar\/([^"]+)"/);
    assert.ok(existsSync(join(root, '_site', image)), `${f} share picture`);
    return { url, title: tag(/<title>([^<]+)</), description: tag(/name="description" content="([^"]+)"/) };
  });
  for (const key of ['url', 'title', 'description']) assert.notEqual(pages[0][key], pages[1][key], key);
  for (const p of pages) assert.ok(p.title.length <= 60 && p.description.length <= 160, p.url);
});

test('the live demo answers a sentence without a model key or a server', async () => {
  const replies = JSON.parse(readFileSync(join(root, 'tests/fixtures/model-replies.json'), 'utf8'));
  const r = await route('/api/ask', { text: 'Ugh, I have been sitting all day. Can you find me 45 minutes for a walk after 8 tonight?', timeZone: 'Europe/London', now: '2026-03-02T09:00:00Z' }, { replies, env: {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.proposal.kind, 'slot');
  assert.equal(r.body.source, 'recorded');
  const bad = await route('/api/plan-preview', { intent: { kind: 'nope' } }, { env: {} });
  assert.equal(bad.status, 400);
});

test('every step of the guided tour has its narration, and every sentence in it is one the live demo plans', async () => {
  const replies = JSON.parse(readFileSync(join(root, 'tests/fixtures/model-replies.json'), 'utf8'));
  const { body: { busy } } = await route('/api/ask', { text: 'x', timeZone: 'America/Chicago' }, { replies, env: {} });
  for (const s of STEPS) {
    assert.ok(existsSync(join(root, 'site/voice', `${s.after}.mp3`)), `${s.after} has its clip`);
    assert.ok(s.caption.split(' ').length > 3, `${s.after} has its words as a caption`);
    if (s.tap) continue; // a tap on the card the sentence before it drew
    const r = await route('/api/ask', { text: s.say, timeZone: 'America/Chicago', busy }, { replies, env: {} });
    assert.equal(r.status, 200, s.say);
    assert.ok(r.body.proposal?.blocks.length, s.say);
    assert.ok(r.body.reply.split(' ').length <= 3, `short reply: ${r.body.reply}`);
    assert.ok(r.body.proposal.blocks.every((b) => !/^(Task|Your deadline)\b/.test(b.title)), s.say);
  }
});
