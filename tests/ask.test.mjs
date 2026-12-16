import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fromWall, planPreview, PlanInputError, replanPreview, toWall } from '../src/ask/engine.mjs';
import { askRoute, sampleBusy } from '../src/ask/api.mjs';
import { readAsk } from '../src/ask/reader.mjs';

const SH = 'Asia/Shanghai', NY = 'America/New_York';
const NOW = '2026-12-07T01:10:00.000Z'; // Monday 09:10 in Shanghai
const local = (tz, iso) => new Date(toWall(tz, Date.parse(iso))).toISOString().slice(0, 16);
const overlaps = (a, b) => Date.parse(a.start) < Date.parse(b.end) && Date.parse(a.end) > Date.parse(b.start);
const busy = [
  { start: '2026-12-07T02:00:00Z', end: '2026-12-07T04:00:00Z', title: 'Class' }, // 10-12 local
  { start: '2026-12-07T06:00:00Z', end: '2026-12-07T09:00:00Z', title: 'Work' }, // 14-17 local
];
const steps = [{ title: 'Read the lease', minutes: 60 }, { title: 'Fix the issues', minutes: 120 }, { title: 'Sign and send', minutes: 30 }];
const due = '2026-12-10T09:00:00Z'; // Thursday 17:00 Shanghai
const noKey = { env: {}, fetch: () => { throw new Error('no network in tests'); } };

test('wall clock round-trips across both DST changes', () => {
  for (const iso of ['2026-03-08T06:30:00Z', '2026-11-01T05:30:00Z', NOW]) assert.equal(fromWall(NY, toWall(NY, Date.parse(iso))), Date.parse(iso));
});

test('a slot skips events and lunch on the local clock', () => {
  const p = planPreview({ intent: { kind: 'slot', title: 'Call mom', minutes: 60 }, now: NOW, timeZone: SH, busy });
  // 13:00-14:00 would touch Work at 14:00: a slot keeps 15 minutes clear on both sides
  assert.equal(local(SH, p.blocks[0].start), '2026-12-07T17:15');
  const gap = 15 * 60000, padded = (e) => ({ start: new Date(Date.parse(e.start) - gap).toISOString(), end: new Date(Date.parse(e.end) + gap).toISOString() });
  assert.equal(p.blocks.some((b) => busy.some((e) => overlaps(b, padded(e)))), false);
});

test('"after 8 tonight" allows a late end and skips a busy evening hour', () => {
  const p = planPreview({ intent: { kind: 'slot', title: 'Walk', minutes: 45, after: '20:00' }, now: NOW, timeZone: SH, busy: [...busy, { start: '2026-12-07T12:00:00Z', end: '2026-12-07T13:00:00Z' }] });
  assert.equal(local(SH, p.blocks[0].start), '2026-12-07T21:15');
  assert.deepEqual(p.notes, []);
});

test('a full window falls back to the next free time and says so', () => {
  const p = planPreview({ intent: { kind: 'slot', title: 'Walk', minutes: 45, after: '21:00', before: '21:30' }, now: NOW, timeZone: SH, busy });
  assert.deepEqual(p.notes, [{ code: 'window_full' }]);
  assert.equal(p.blocks.length, 1);
});

test('"another time" never offers the same slot twice', () => {
  const a = planPreview({ intent: { kind: 'slot', title: 'Stretch', minutes: 30 }, now: NOW, timeZone: SH, busy });
  const b = replanPreview({ proposal: a, change: { type: 'another' }, busy });
  const c = replanPreview({ proposal: b, change: { type: 'another' }, busy });
  const starts = [a, b, c].map((p) => p.blocks[0].start);
  assert.equal(new Set(starts).size, 3);
  assert.ok(Date.parse(starts[1]) > Date.parse(starts[0]));
  assert.equal(c.skipped.length, 2);
  // Another time for "after 8 tonight" stays that evening and does not overlap the first offer.
  const walk = planPreview({ intent: { kind: 'slot', title: 'Walk', minutes: 45, day: '2026-12-07', after: '20:00' }, now: NOW, timeZone: SH, busy });
  const next = replanPreview({ proposal: walk, change: { type: 'another' }, busy });
  assert.equal(local(SH, next.blocks[0].start), '2026-12-07T20:45');
  assert.deepEqual(next.notes, []);
});

test('deadline steps are ordered, clear of events, inside the day and before the due time', () => {
  const p = planPreview({ intent: { kind: 'deadline', title: 'Lease', due, steps }, now: NOW, timeZone: SH, busy });
  assert.deepEqual(p.blocks.map((b) => b.step), [1, 2, 3]);
  for (let i = 1; i < p.blocks.length; i++) assert.ok(Date.parse(p.blocks[i].start) >= Date.parse(p.blocks[i - 1].end));
  assert.ok(Date.parse(p.blocks.at(-1).end) <= Date.parse(due));
  for (const b of p.blocks) {
    assert.equal(busy.some((e) => overlaps(b, e)), false);
    const hm = local(SH, b.start).slice(11);
    assert.ok(hm >= '07:00' && hm < '23:00', hm);
  }
});

test('tight time shortens steps; an assumed due time and a passed date are reported', () => {
  const tight = planPreview({ intent: { kind: 'deadline', title: 'Essay', due: '2026-12-07T13:00:00Z', dueAssumed: true }, now: NOW, timeZone: SH, busy });
  assert.ok(tight.notes.some((n) => n.code === 'steps_shortened'));
  assert.ok(tight.notes.some((n) => n.code === 'due_assumed'));
  const passed = planPreview({ intent: { kind: 'deadline', title: 'Essay', due: '2026-12-06T09:00:00Z' }, now: NOW, timeZone: SH });
  assert.deepEqual(passed, { ...passed, blocks: [], notes: [{ code: 'due_passed' }] });
});

test('moving a step re-plans only the later steps; more time keeps the deadline', () => {
  const p = planPreview({ intent: { kind: 'deadline', title: 'Lease', due, steps }, now: NOW, timeZone: SH, busy });
  const r = replanPreview({ proposal: p, change: { type: 'move', blockId: 'step-2', start: '2026-12-10T05:00:00Z' }, busy });
  assert.deepEqual(r.blocks[0], p.blocks[0]);
  assert.equal(r.blocks[1].start, '2026-12-10T05:00:00.000Z');
  assert.ok(Date.parse(r.blocks[2].start) >= Date.parse(r.blocks[1].end));
  assert.equal(r.blocks[2].moved, true);
  const m = replanPreview({ proposal: p, change: { type: 'more-time', blockId: 'step-2', minutes: 60 }, busy });
  const s2 = m.blocks.find((b) => b.id === 'step-2');
  assert.equal(Date.parse(s2.end) - Date.parse(s2.start), 180 * 60_000);
  assert.ok(Date.parse(m.blocks.at(-1).end) <= Date.parse(due));
});

test('bad input is refused with a message that does not echo the input', () => {
  assert.throws(() => planPreview({ intent: { kind: 'slot', title: 'Walk' }, now: NOW, timeZone: '+08:00' }), PlanInputError);
  assert.throws(() => planPreview({ intent: { kind: 'slot', title: 'Walk' }, now: '2026-12-07 09:00', timeZone: SH }), PlanInputError);
  assert.throws(() => planPreview({ intent: { kind: 'meeting', title: 'x' }, now: NOW, timeZone: SH }), PlanInputError);
  try { planPreview({ intent: { kind: 'slot', title: 'Walk' }, now: NOW, timeZone: SH, busy: [{ start: 'x', end: 'y', title: 'Secret meeting' }] }); } catch (e) { assert.doesNotMatch(e.message, /Secret/); }
});

test('300 random weeks in three time zones: no overlap, in order, before the deadline', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let n = 0; n < 300; n++) {
    const tz = [SH, NY, 'Europe/London'][n % 3];
    const events = Array.from({ length: Math.floor(rnd() * 25) }, () => {
      const s = Date.parse(NOW) + Math.floor(rnd() * 6 * 96) * 900_000;
      return { start: new Date(s).toISOString(), end: new Date(s + (1 + Math.floor(rnd() * 8)) * 900_000).toISOString() };
    });
    const dueMs = Date.parse(NOW) + (1 + Math.floor(rnd() * 6)) * 86_400_000;
    const p = planPreview({ intent: { kind: 'deadline', title: 'Task', due: new Date(dueMs).toISOString() }, now: NOW, timeZone: tz, busy: events });
    for (const [i, b] of p.blocks.entries()) {
      assert.equal(events.some((e) => overlaps(b, e)), false);
      assert.ok(Date.parse(b.end) <= dueMs && Date.parse(b.start) >= Date.parse(NOW));
      if (i) assert.ok(Date.parse(b.start) >= Date.parse(p.blocks[i - 1].end));
    }
    const s = planPreview({ intent: { kind: 'slot', title: 'Gym', minutes: 15 + Math.floor(rnd() * 6) * 15 }, now: NOW, timeZone: tz, busy: events });
    for (const b of s.blocks) assert.equal(events.some((e) => overlaps(b, e)), false);
  }
});

test('the reader turns sentences into local intents without a model', async () => {
  const walk = await readAsk('Ugh, I have been sitting all day. Can you find me 45 minutes for a walk after 8 tonight?', { timeZone: SH, now: NOW, ...noKey, replies: (await import('../tests/fixtures/model-replies.json', { with: { type: 'json' } })).default });
  assert.deepEqual(walk.intent, { kind: 'slot', title: 'Walk', minutes: 45, day: '2026-12-07', after: '20:00' });
  const mom = await readAsk('Find me an hour to call my mom tomorrow', { timeZone: SH, now: NOW, ...noKey, replies: {} });
  assert.equal(mom.intent.day, '2026-12-08');
  assert.equal(mom.intent.minutes, 60);
  const due = await readAsk('The report is due Thursday at 3 pm', { timeZone: SH, now: NOW, ...noKey, replies: {} });
  assert.equal(due.intent.kind, 'deadline');
  assert.equal(local(SH, due.intent.due), '2026-12-10T15:00');
  const more = await readAsk('the main work needs an hour more', { timeZone: SH, now: NOW, openDeadline: true, ...noKey, replies: {} });
  assert.deepEqual({ type: more.type, step: more.step, minutes: more.minutes }, { type: 'more-time', step: 2, minutes: 60 });
});

test('without a model, the hour or evening in the sentence is kept for every thing it names', async () => {
  const read = async (t) => (await readAsk(t, { timeZone: SH, now: NOW, ...noKey, replies: {} })).intent;
  const two = await read('Tomorrow after 7 pm, an hour to write the plan and half an hour to read');
  assert.deepEqual(two, { kind: 'slot', title: 'Write the plan', minutes: 60, day: '2026-12-08', after: '19:00', also: [{ title: 'Read', minutes: 30 }] });
  assert.equal((await read('Find me 45 minutes for a walk after 8 tonight')).after, '20:00');
  assert.equal((await read('Find me an hour to read tomorrow evening')).after, '18:00');
  assert.equal((await read('Find me 30 minutes to read tomorrow after 9')).after, undefined); // morning or evening: not guessed
  assert.equal((await read('Find me an hour to read tomorrow after 7:30 pm')).after, '19:30');
  assert.notEqual((await read('Find me an hour for a walk in the evening after 2 days'))?.after, '14:00');
  const r = await askRoute({ text: 'Tomorrow after 7 pm, an hour to write the plan and half an hour to read', timeZone: SH }, { env: {}, replies: {}, clock: () => new Date(NOW) });
  for (const b of r.body.proposal.blocks) assert.ok(local(SH, b.start) >= '2026-12-08T19:00', `${b.title} starts after 7 pm`);
});

test('the Ask route plans on a sample week in the caller\'s time zone and keeps follow-ups on the open plan', async () => {
  const first = await askRoute({ text: 'The report is due Thursday at 3 pm', timeZone: NY, now: NOW }, noKey);
  assert.equal(first.status, 200);
  assert.equal(first.body.proposal.kind, 'deadline');
  assert.deepEqual(first.body.busy, sampleBusy(NY, NOW));
  for (const b of first.body.proposal.blocks) assert.equal(first.body.busy.some((e) => overlaps(b, e)), false);
  const more = await askRoute({ text: 'the main work needs 30 more minutes', timeZone: NY, now: NOW, proposal: first.body.proposal, busy: first.body.busy }, noKey);
  const s2 = more.body.proposal.blocks.find((b) => b.step === 2);
  assert.equal(Date.parse(s2.end) - Date.parse(s2.start), 150 * 60_000);
  assert.match(more.body.reply, /^\+\d+ min$/);
  // No free six-hour block before Thursday 3 pm on the sample week: say so, change nothing.
  const stuck = await askRoute({ text: 'the main work needs 4 more hours', timeZone: NY, now: NOW, proposal: first.body.proposal, busy: first.body.busy }, noKey);
  assert.equal(stuck.body.reply, 'No room');
  assert.deepEqual(stuck.body.proposal.blocks, first.body.proposal.blocks);
  const none = await askRoute({ text: 'had hotpot last night, it was great', timeZone: NY, now: NOW }, noKey);
  assert.equal(none.body.proposal, null);
  assert.equal((await askRoute({ text: '  ' }, noKey)).status, 400);
});

test('more time never runs past 23:00 or into the next day', () => {
  const late = [{ start: '2026-12-07T01:00:00Z', end: '2026-12-07T12:45:00Z' }]; // 09:00-20:45 local
  // due 08:30 next morning: no daytime is left, so the evening is used
  const p = planPreview({ intent: { kind: 'deadline', title: 'Essay', due: '2026-12-08T00:30:00Z', steps: [{ title: 'Write', minutes: 60 }] }, now: NOW, timeZone: SH, busy: late });
  assert.equal(local(SH, p.blocks[0].start), '2026-12-07T21:00');
  const m = replanPreview({ proposal: p, change: { type: 'more-time', blockId: 'step-1', minutes: 90 }, busy: late });
  for (const b of m.blocks) assert.ok(local(SH, b.start).slice(11) >= '07:00' && local(SH, b.end).slice(11) <= '23:00' && local(SH, b.end).slice(0, 10) === local(SH, b.start).slice(0, 10), JSON.stringify(m.blocks));
});

test('a move onto busy time is taken as asked', () => {
  const p = planPreview({ intent: { kind: 'deadline', title: 'Lease', due, steps }, now: NOW, timeZone: SH, busy });
  const r = replanPreview({ proposal: p, change: { type: 'move', blockId: 'step-2', start: '2026-12-08T02:00:00Z' }, busy: [...busy, { start: '2026-12-08T02:00:00Z', end: '2026-12-08T04:00:00Z' }] });
  assert.deepEqual(r.notes, []);
  assert.equal(r.blocks.find((b) => b.id === 'step-2').start, '2026-12-08T02:00:00.000Z');
});

test('a move before the previous step, before now or after the due time is refused', () => {
  const p = planPreview({ intent: { kind: 'deadline', title: 'Lease', due, steps }, now: NOW, timeZone: SH, busy });
  for (const [id, start] of [['step-2', '2026-12-07T00:00:00Z'], ['step-3', '2026-12-20T02:00:00Z'], ['step-2', '2026-12-08T15:00:00Z']]) {
    const r = replanPreview({ proposal: p, change: { type: 'move', blockId: id, start }, busy: [...busy, { start: '2026-12-08T02:00:00Z', end: '2026-12-08T04:00:00Z' }] });
    assert.deepEqual(r.notes, [{ code: 'move_not_free' }], `${id} ${start}`);
    assert.deepEqual(r.blocks, p.blocks);
  }
});

test('meal time and the gap are used last, when nothing else is free before the due time', () => {
  // Local Mon 7 Dec in Shanghai: busy 09:00-12:00 and 13:00-21:00, due 14:00. Only lunch is left by then.
  const day = [{ start: '2026-12-07T01:00:00Z', end: '2026-12-07T04:00:00Z' }, { start: '2026-12-07T05:00:00Z', end: '2026-12-07T13:00:00Z' }];
  const p = planPreview({ intent: { kind: 'deadline', title: 'Call', due: '2026-12-07T06:00:00Z', steps: [{ title: 'Call', minutes: 30 }] }, now: '2026-12-07T01:30:00Z', timeZone: SH, busy: day });
  assert.equal(p.blocks.length, 1);
  assert.equal(local(SH, p.blocks[0].start), '2026-12-07T12:00');
});

test('steps keep their own length when there is room, and an asked window lands on the grid', () => {
  const p = planPreview({ intent: { kind: 'deadline', title: 'X', due: '2026-12-21T09:00:00Z', steps: [{ title: 'a', minutes: 50 }, { title: 'b', minutes: 5 }] }, now: NOW, timeZone: SH, busy });
  assert.deepEqual(p.blocks.map((b) => (Date.parse(b.end) - Date.parse(b.start)) / 60000), [50, 5]);
  assert.deepEqual(p.notes, []);
  const s = planPreview({ intent: { kind: 'slot', title: 'Read', minutes: 30, day: '2026-12-07', after: '20:10' }, now: NOW, timeZone: SH, busy });
  assert.equal(local(SH, s.blocks[0].start), '2026-12-07T20:15');
});

test('another time keeps the offer when the asked window has nothing else', () => {
  const evening = [...busy, { start: '2026-12-07T12:45:00Z', end: '2026-12-07T15:30:00Z' }]; // 20:45-23:30 local
  const p = planPreview({ intent: { kind: 'slot', title: 'Walk', minutes: 45, day: '2026-12-07', after: '20:00' }, now: NOW, timeZone: SH, busy: evening });
  const r = replanPreview({ proposal: p, change: { type: 'another' }, busy: evening });
  assert.deepEqual(r.notes, [{ code: 'no_other_time' }]);
  assert.deepEqual(r.blocks, p.blocks);
});

test('the reader handles tomorrow on a DST day, a late hour and a change with no number', async () => {
  const opts = { timeZone: NY, now: '2026-11-01T04:30:00Z', ...noKey, replies: {} };
  assert.equal((await readAsk('Find me an hour to call my mom tomorrow', opts)).intent.day, '2026-11-02');
  const more = await readAsk('I need more time for the main work', { timeZone: SH, now: NOW, openDeadline: true, ...noKey, replies: {} });
  assert.deepEqual({ type: more.type, step: more.step, minutes: more.minutes }, { type: 'more-time', step: 2, minutes: 30 });
});

test('a move off the grid is refused, and more time for a windowed slot stays in its window', () => {
  const p = planPreview({ intent: { kind: 'deadline', title: 'Lease', due, steps }, now: NOW, timeZone: SH, busy });
  assert.deepEqual(replanPreview({ proposal: p, change: { type: 'move', blockId: 'step-2', start: '2026-12-08T01:07:00Z' }, busy }).notes, [{ code: 'move_not_free' }]);
  const evening = [...busy, { start: '2026-12-07T12:45:00Z', end: '2026-12-07T15:00:00Z' }]; // 20:45-23:00 local
  const w = planPreview({ intent: { kind: 'slot', title: 'Walk', minutes: 45, day: '2026-12-07', after: '20:00' }, now: NOW, timeZone: SH, busy: evening });
  const m = replanPreview({ proposal: w, change: { type: 'more-time', blockId: 'slot-1', minutes: 30 }, busy: evening });
  assert.deepEqual(m.notes, [{ code: 'no_room_for_change' }]);
  assert.deepEqual(m.blocks, w.blocks);
});

test('activity ideas are not part of Ask', () => {
  assert.throws(() => planPreview({ intent: { kind: 'ideas', candidates: [], interests: [] }, now: NOW, timeZone: SH, busy }), PlanInputError);
});

test('moving one item offers its group in order, leaves unrelated items, and respects declines', () => {
  const day = (hm) => `2026-12-12T${hm}:00+08:00`;
  const items = [
    { id: 's', title: 'Shopping', start: day('09:30'), end: day('10:30'), group: 'g' },
    { id: 'c', title: 'Cooking', start: day('11:00'), end: day('12:00'), group: 'g' },
    { id: 'l', title: 'Lunch', start: day('12:00'), end: day('13:30'), group: 'g' },
    { id: 'p', title: 'Post office', start: day('16:00'), end: day('16:30') },
  ];
  const p = planPreview({ intent: { kind: 'move', itemId: 's', to: '14:00' }, now: NOW, timeZone: SH, busy: items });
  assert.deepEqual(p.blocks.map((b) => [b.id, local(SH, b.start).slice(11)]), [['s', '14:00'], ['c', '16:45'], ['l', '18:00']]);
  assert.equal(p.blocks[0].from.start, day('09:30'));
  assert.ok(p.blocks.slice(1).every((b) => b.together));
  const only = planPreview({ intent: { kind: 'move', itemId: 's', by: 60, declined: ['c', 'l'] }, now: NOW, timeZone: SH, busy: items });
  assert.deepEqual(only.blocks.map((b) => b.id), ['s']);
  assert.throws(() => planPreview({ intent: { kind: 'move', itemId: 'nope', by: 60 }, now: NOW, timeZone: SH, busy: items }), PlanInputError);
});

test('the Ask route plans no activity ideas and moves related items on the sample week', async () => {
  const ask = (text) => askRoute({ text, timeZone: SH, now: NOW }, noKey);
  for (const t of ['I am bored this weekend. Any ideas for something fun? I like live music and good food.', 'any ideas for this weekend? I like films']) {
    const r = await ask(t);
    assert.equal(r.body.proposal, null, t);
    assert.equal(r.body.reply, "Can't plan that", t);
  }
  const move = await ask("I can't shop that early, push my grocery run to the afternoon");
  assert.equal(move.body.proposal.kind, 'move');
  assert.deepEqual(move.body.proposal.blocks.map((b) => b.title), ['Shopping', 'Cooking', 'Lunch with Sam']);
  assert.equal(move.body.reply, 'Move together?');
  assert.ok(!move.body.proposal.blocks.some((b) => b.title === 'Post office'));
});

test('a move keeps the plan in order whichever part moves, and says what has no room', () => {
  const d = (hm) => `2026-12-12T${hm}:00+08:00`;
  const items = [
    { id: 's', title: 'Shopping', start: d('09:30'), end: d('10:30'), group: 'g' },
    { id: 'c', title: 'Cooking', start: d('11:00'), end: d('12:00'), group: 'g' },
    { id: 'l', title: 'Lunch', start: d('12:00'), end: d('13:30'), group: 'g' },
  ];
  const order = (p) => [...p.blocks].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).map((b) => b.id).join('');
  assert.equal(order(planPreview({ intent: { kind: 'move', itemId: 'c', to: '15:00' }, now: NOW, timeZone: SH, busy: items })), 'scl');
  const earlier = planPreview({ intent: { kind: 'move', itemId: 'l', by: -60 }, now: NOW, timeZone: SH, busy: items });
  assert.equal(order(earlier), 'scl');
  assert.equal(local(SH, earlier.blocks[0].start), '2026-12-12T11:00');
  const late = planPreview({ intent: { kind: 'move', itemId: 's', to: '20:00' }, now: NOW, timeZone: SH, busy: items });
  // Lunch has no room after 20:00: the shopping moves alone and the rest stays, rather than out of order.
  assert.deepEqual(late.blocks.map((b) => [b.id, local(SH, b.start).slice(11)]), [['s', '20:00']]);
  assert.deepEqual(late.notes, [{ code: 'not_all_fit', left: ['c', 'l'] }]);
  const blocked = [{ id: 'g', title: 'Gym', start: d('14:00'), end: d('16:00') }, { id: 'x', title: 'Dentist', start: d('16:00'), end: d('17:00') }];
  const back = planPreview({ intent: { kind: 'move', itemId: 'x', by: -60 }, now: NOW, timeZone: SH, busy: blocked });
  assert.ok(Date.parse(back.blocks[0].start) < Date.parse(d('14:00')));
  assert.equal(local(SH, planPreview({ intent: { kind: 'move', itemId: 's', day: '2026-12-13' }, now: NOW, timeZone: SH, busy: items }).blocks[0].start), '2026-12-13T09:30');
});

test('ordinary requests are not read as moves; move sentences find the item, the time and the day', async () => {
  const busyItems = sampleBusy(SH, NOW);
  const read = (text) => readAsk(text, { timeZone: SH, now: NOW, busy: busyItems, ...noKey, replies: {} });
  for (const t of ['Find me 30 minutes to stretch after lunch later today', "I'll go to the post office later, find me 20 minutes to read", 'Find time to review my lecture notes later this week', 'The lecture slides are due Thursday, I will do them later']) assert.notEqual((await read(t)).type, 'move', t);
  const m = await read('push my grocery run to tomorrow');
  assert.equal(m.type, 'move');
  assert.equal(m.title, 'Shopping');
  assert.equal(m.day, '2026-12-08');
  assert.equal((await read('move shopping to the next day')).day, '2026-12-13');
});

test('each answer to a move is planned on its own and never overlaps what stays; a past time is refused', async () => {
  const r = await askRoute({ text: 'move lunch with Sam earlier', timeZone: 'Europe/London', now: NOW }, noKey);
  const busyItems = r.body.busy;
  for (const c of r.body.proposal.choices) {
    const staying = busyItems.filter((b) => !c.ids.includes(b.id));
    for (const b of c.blocks) assert.equal(staying.some((x) => overlaps(b, x)), false, `${c.ids} ${b.title}`);
    assert.deepEqual(c.blocks.map((b) => b.id).sort(), [...c.ids].sort());
  }
  for (const t of ['Bring snacks to the lecture', 'Should I move to a new flat before my lecture?', 'Remind me to bring the parcel to the post office at 4']) {
    assert.notEqual((await askRoute({ text: t, timeZone: SH, now: NOW }, noKey)).body.proposal?.kind, 'move', t);
  }
  const items = [{ id: 'b', title: 'Dentist', start: '2026-12-07T08:00:00Z', end: '2026-12-07T09:00:00Z' }];
  assert.deepEqual(planPreview({ intent: { kind: 'move', itemId: 'b', to: '09:00' }, now: '2026-12-07T06:00:00Z', timeZone: SH, busy: items }).notes, [{ code: 'time_passed' }]);
});

test('an asked-for late evening runs to midnight at most, never past it', () => {
  for (const [after, minutes] of [['22:00', 120], ['22:30', 60], ['23:00', 90]]) {
    const p = planPreview({ intent: { kind: 'slot', title: 'Read', minutes, after }, now: NOW, timeZone: SH, busy: [] });
    for (const b of p.blocks) {
      const s = local(SH, b.start), e = local(SH, new Date(Date.parse(b.end) - 1).toISOString());
      assert.equal(s.slice(0, 10), e.slice(0, 10), `${after} ${minutes}: ${s} to ${b.end}`);
      assert.ok(s.slice(11) >= '07:00', s);
    }
  }
});

test('daytime comes first: an early or late time is used only when no daytime is free before it is needed', () => {
  const p = planPreview({ intent: { kind: 'slot', title: 'Stretch', minutes: 30 }, now: '2026-12-07T13:10:00Z', timeZone: SH, busy: [] }); // 21:10 local
  assert.equal(local(SH, p.blocks[0].start), '2026-12-08T09:00');
  const asked = planPreview({ intent: { kind: 'slot', title: 'Walk', minutes: 45, after: '20:00' }, now: NOW, timeZone: SH, busy: [] });
  assert.equal(local(SH, asked.blocks[0].start), '2026-12-07T20:00'); // an evening the user asked for is theirs
  const full = [{ start: '2026-12-07T01:00:00Z', end: '2026-12-07T13:00:00Z' }]; // 09:00-21:00 local
  const tonight = planPreview({ intent: { kind: 'deadline', title: 'Essay', due: '2026-12-08T00:30:00Z', steps: [{ title: 'Write', minutes: 60 }] }, now: NOW, timeZone: SH, busy: full });
  assert.equal(local(SH, tonight.blocks[0].start), '2026-12-07T21:15');
});

test('every note the engine can give has its words on the page and its code in the README', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const codes = new Set([...read('src/ask/engine.mjs').matchAll(/code: '(\w+)'/g)].map((m) => m[1]));
  assert.ok(codes.size > 8);
  const page = read('public/ask.js'), doc = read('README.md');
  for (const code of codes) {
    assert.match(page, new RegExp(`^  ${code}: \\(`, 'm'), `${code} on the page`);
    assert.ok(doc.includes(`\`${code}\``), `${code} in the README`);
  }
});

test('a step that can never fit, in a plan without a due date, is dropped instead of searched for without end', () => {
  const at = (h) => new Date(Date.parse('2026-12-07T00:00:00Z') + h * 3600000).toISOString();
  const blocks = [{ id: 'a', title: 'A', start: at(9), end: at(10), step: 1 }, { id: 'b', title: 'B', start: at(10), end: at(33), step: 2 }];
  const r = replanPreview({ proposal: { kind: 'deadline', timeZone: 'UTC', now: at(8), blocks }, busy: [], change: { type: 'move', blockId: 'a', start: at(10) } });
  assert.deepEqual(r.blocks.map((b) => b.id), ['a']);
  assert.deepEqual(r.notes, [{ code: 'no_room_for_change' }]);
});

test('the Ask routes answer broken JSON, an oversized body and a wrong address with a clear status, in one shape', async (t) => {
  const { createServer } = await import('node:http');
  const { handleAsk } = await import('../src/ask/api.mjs');
  const server = createServer(async (req, res) => { if (!(await handleAsk(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const send = (path, body) => fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', body });
  for (const [body, error] of [['{"text":', 'invalid JSON'], [JSON.stringify({ text: 'x'.repeat(300_000) }), 'body too large'], ['{}', 'text is required']]) {
    const res = await send('/api/ask', body);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error });
  }
  assert.equal((await send('/api/ask/week', '{"timeZone":"Europe/London"}')).status, 200);
  assert.equal((await send('/api/nothing', '{}')).status, 404);
});
