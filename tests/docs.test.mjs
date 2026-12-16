import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const read = (file) => readFileSync(join(root, file), 'utf8');
const files = (dir) => readdirSync(join(root, dir)).flatMap((f) => (statSync(join(root, dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
const docs = ['README.md', 'AGENTS.md', 'benchmark/README.md', ...files('docs').filter((f) => f.endsWith('.md'))];

test('every file the docs link to exists', () => {
  for (const doc of docs)
    for (const [, target] of read(doc).matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g))
      if (!/^(https?:|mailto:)/.test(target)) assert.ok(existsSync(join(root, dirname(doc), target)), `${doc} links to ${target}`);
});

test('the settings table in the README lists every setting the code reads, and no other', () => {
  const code = ['server.mjs', ...['src', 'benchmark', 'scripts'].flatMap(files).filter((f) => f.endsWith('.mjs'))];
  const used = new Set(code.flatMap((f) => [...read(f).matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1])));
  used.delete('NODE_TEST_CONTEXT'); // set by `node --test` itself
  const table = read('README.md').split('## Settings')[1].split('\n## ')[0];
  const listed = new Set([...table.matchAll(/`([A-Z][A-Z0-9_]+)(?:=[^`]*)?`/g)].map((m) => m[1]));
  assert.deepEqual([...listed].sort(), [...used].sort());
});
