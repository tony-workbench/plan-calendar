// The optional reader through the local `claude` command, checked with a stand-in program: no model is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readIntent } from '../src/planner/approaches/hybrid-live.mjs';

const fake = (body) => {
  const f = join(mkdtempSync(join(tmpdir(), 'claude-')), 'claude');
  writeFileSync(f, `#!/bin/sh\ncat > "$(dirname "$0")/prompt.txt"\necho "$*" > "$(dirname "$0")/args.txt"\n${body}\n`);
  chmodSync(f, 0o755);
  return f;
};

test('with PLANNER_CLAUDE_LOCAL=1 the request is read by Claude Sonnet 5.5 with no tools', async () => {
  const bin = fake(`echo '{"is_error":false,"result":"{\\"kind\\":\\"basic\\",\\"title\\":\\"walk\\",\\"minutes\\":45,\\"when\\":\\"tonight\\",\\"afterHour\\":20}"}'`);
  const r = await readIntent('Find me 45 minutes for a walk after 8 tonight', { nowMs: Date.now(), env: { PLANNER_CLAUDE_LOCAL: '1', PLANNER_CLAUDE_BIN: bin } });
  assert.equal(r.source, 'live');
  assert.equal(r.reply.afterHour, 20);
  const { readFileSync } = await import('node:fs');
  const args = readFileSync(join(bin, '..', 'args.txt'), 'utf8');
  assert.match(args, /--model claude-sonnet-5-5/);
  assert.match(args, /--tools {2}--strict-mcp-config/);
  assert.match(readFileSync(join(bin, '..', 'prompt.txt'), 'utf8'), /Request: "Find me 45 minutes/);
});

test('when Claude fails or answers badly, the rules read the request and say why', async () => {
  for (const body of ['exit 1', `echo 'not json'`, `echo '{"is_error":false,"result":"sure!"}'`]) {
    const r = await readIntent('Find me 45 minutes for a walk tomorrow', { nowMs: Date.now(), env: { PLANNER_CLAUDE_LOCAL: '1', PLANNER_CLAUDE_BIN: fake(body) } });
    assert.equal(r.source, 'rules');
    assert.match(r.fallback, /live model did not answer/);
  }
});
