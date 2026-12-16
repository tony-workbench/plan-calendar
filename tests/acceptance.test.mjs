// The calendar-write acceptance cases (draft → confirm → write), one test per case, against the simulated
// calendar in public/calendar.mjs. The four groups follow the product plan: normal, errors and permissions,
// saving and other devices, compatibility and recovery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPreview, replanPreview } from '../src/ask/engine.mjs';
import { askRoute } from '../src/ask/api.mjs';
import { fakeCalendar, memoryStore } from '../public/calendar.mjs';
import { createDrafts, outOfScope, pickTarget } from '../public/drafts.mjs';

const TZ = 'Asia/Shanghai';
const NOW = '2026-12-07T01:10:00.000Z'; // Monday 09:10 in Shanghai
const at = (date, hm) => new Date(`${date}T${hm}:00+08:00`).toISOString();
const TUE = '2026-12-08';
const CALENDARS = [{ id: 'personal', name: 'Personal', primary: true }, { id: 'work', name: 'Work', readOnly: true }];
const EVENTS = [
  { id: 'standup', calendarId: 'work', title: 'Standup', start: at(TUE, '10:00'), end: at(TUE, '11:00') },
  { id: 'review', title: 'Personal review', start: at(TUE, '14:00'), end: at(TUE, '15:00'), location: 'Desk', notes: 'Look back at the week' },
  { id: 'team', title: 'Team sync', start: at(TUE, '15:30'), end: at(TUE, '16:00'), attendees: ['Sam'] },
  { id: 'gym', title: 'Gym', start: at(TUE, '07:00'), end: at(TUE, '08:00'), recurrence: 'weekly' },
  { id: 'yoga', title: 'Yoga', kind: 'rest', start: at(TUE, '18:00'), end: at(TUE, '19:00') },
];

function setup() {
  const store = memoryStore();
  const calendar = fakeCalendar(store, { calendars: CALENDARS, events: EVENTS });
  const drafts = createDrafts(store, calendar);
  return { store, calendar, drafts, writes: () => calendar.peek().writes, events: () => calendar.peek().events };
}
const range = [NOW, new Date(Date.parse(NOW) + 30 * 86_400_000).toISOString()];
/** What the page does for a sentence: read the calendar, plan, open a draft. */
async function preview(s, intent, { request = 'test', target = 'personal' } = {}) {
  let busy = [], checked = false, coverage = 'none';
  const st = s.calendar.status();
  if (st.connected && !st.offline) {
    const r = await s.calendar.list(...range);
    busy = r.events; checked = r.complete; coverage = r.complete ? 'full' : 'partial';
  }
  const proposal = planPreview({ intent, now: NOW, timeZone: TZ, busy });
  const basis = Object.fromEntries(busy.filter((e) => proposal.blocks.some((b) => b.id === e.id)).map((e) => [e.id, { version: e.version, start: e.start, end: e.end }]));
  const { draft } = s.drafts.start({ request, proposal, checked, coverage, target, basis, seen: busy.map((e) => ({ id: e.id, version: e.version })) });
  return { draft, busy };
}
const moveTo = (d, busy, id, start) => replanPreview({ proposal: d.proposal, change: { type: 'move', blockId: id, start }, busy });
const local = (iso) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(11, 16);
const TWO = { kind: 'slot', title: 'Write the plan', minutes: 60, day: TUE, also: [{ title: 'Read', minutes: 30 }] };

// ---- normal ----

test('1 two new items, tweaked twice, are created once each at their final times; nothing is written before confirm', async () => {
  const s = setup();
  let { draft, busy } = await preview(s, TWO);
  assert.equal(draft.proposal.blocks.length, 2);
  for (const [id, hm] of [['slot-1', '16:15'], ['slot-2', '20:00']]) {
    draft = s.drafts.edit(draft.id, draft.version, moveTo(draft, busy, id, at(TUE, hm))).draft;
  }
  assert.equal(s.writes(), 0);
  const r = await s.drafts.confirm(draft.id, draft.version, draft.token);
  assert.equal(r.draft.status, 'done');
  const made = s.events().filter((e) => e.by === 'planner');
  assert.deepEqual(made.map((e) => [e.title, local(e.start)]).sort(), [['Read', '20:00'], ['Write the plan', '16:15']]);
  assert.equal(s.writes(), 2);
  for (const e of EVENTS) assert.equal(s.events().find((x) => x.id === e.id).start, e.start, `${e.id} unchanged`);
});

test('2 a chosen single event, moved twice, shows its real time → the final time and is updated once, keeping the rest of it', async () => {
  const s = setup();
  let { draft, busy } = await preview(s, { kind: 'move', itemId: 'review', to: '16:30', day: TUE });
  draft = s.drafts.edit(draft.id, draft.version, planPreview({ intent: { kind: 'move', itemId: 'review', to: '17:00', day: TUE }, now: NOW, timeZone: TZ, busy })).draft;
  assert.equal(draft.basis.review.start, at(TUE, '14:00')); // "from" is what the calendar holds, not an earlier preview
  assert.equal(local(draft.proposal.blocks[0].start), '17:00');
  const r = await s.drafts.confirm(draft.id, draft.version, draft.token);
  assert.equal(r.draft.ops.length, 1);
  assert.equal(r.draft.ops[0].from.start, at(TUE, '14:00'));
  const review = s.events().filter((e) => e.title === 'Personal review');
  assert.equal(review.length, 1, 'no copy');
  assert.equal(review[0].id, 'review');
  assert.equal(local(review[0].start), '17:00');
  assert.equal(review[0].location, 'Desk');
  assert.equal(review[0].notes, 'Look back at the week');
  assert.equal(s.writes(), 1);
});

test('3 two edits, two undos: the whole draft comes back step by step; an old confirm button stays dead', async () => {
  const s = setup();
  const first = (await preview(s, TWO)).draft;
  const { busy } = { busy: (await s.calendar.list(...range)).events };
  const v2 = s.drafts.edit(first.id, first.version, moveTo(first, busy, 'slot-1', at(TUE, '16:15'))).draft;
  const v3 = s.drafts.edit(v2.id, v2.version, moveTo(v2, busy, 'slot-2', at(TUE, '20:00'))).draft;
  const u1 = s.drafts.undo(v3.id, v3.version).draft;
  assert.deepEqual(u1.proposal, v2.proposal);
  const u2 = s.drafts.undo(u1.id, u1.version).draft;
  assert.deepEqual(u2.proposal, first.proposal); // both items, their lengths and the asked-for day
  assert.equal(s.drafts.undo(u2.id, u2.version).error, 'nothing');
  for (const old of [first, v2, v3]) assert.equal((await s.drafts.confirm(old.id, old.version, old.token)).error, 'stale');
  assert.equal(s.writes(), 0);
});

test('4 after back-planning, moving one step keeps the order and the due time; only later steps move; no room is said', async () => {
  const s = setup();
  const due = at('2026-12-10', '17:00');
  const { draft, busy } = await preview(s, { kind: 'deadline', title: 'Lease', due, steps: [{ title: 'Read', minutes: 60 }, { title: 'Fix', minutes: 60 }, { title: 'Sign', minutes: 30 }] });
  const [one, two] = draft.proposal.blocks;
  const moved = moveTo(draft, busy, 'step-2', new Date(Date.parse(two.start) + 3_600_000).toISOString());
  assert.equal(moved.blocks.find((b) => b.id === 'step-1').start, one.start, 'an earlier step stays');
  const order = moved.blocks.map((b) => b.start);
  assert.deepEqual([...order].sort(), order);
  assert.ok(moved.blocks.every((b) => Date.parse(b.end) <= Date.parse(due)));
  const late = moveTo(draft, busy, 'step-2', at('2026-12-10', '16:00'));
  assert.ok(late.notes.some((n) => n.code === 'no_room_for_change' || n.code === 'move_not_free'));
});

// ---- errors and permissions ----

test('5 not connected: the draft says it was not checked; after connecting it is planned again and needs a new confirm', async () => {
  const s = setup();
  s.calendar.set({ connected: false });
  const { draft } = await preview(s, { kind: 'slot', title: 'Call mum', minutes: 60, day: TUE, after: '14:00', before: '15:30' });
  assert.equal(draft.checked, false);
  assert.equal(local(draft.proposal.blocks[0].start), '14:00'); // planned blind: it clashes with the review
  assert.equal((await s.drafts.confirm(draft.id, draft.version, draft.token)).error, 'not_connected');
  s.calendar.set({ connected: true });
  // Connecting is not a confirm: the same preview still may not write.
  assert.equal((await s.drafts.confirm(draft.id, draft.version, draft.token)).error, 'unchecked');
  const { events } = await s.calendar.list(...range);
  const again = planPreview({ intent: { kind: 'slot', title: 'Call mum', minutes: 60, day: TUE, after: '14:00', before: '16:30' }, now: NOW, timeZone: TZ, busy: events });
  const v2 = s.drafts.refresh(draft.id, draft.version, again, { checked: true, coverage: 'full', seen: events.map((e) => ({ id: e.id, version: e.version })) }).draft;
  assert.equal(v2.history.length, 0, 'reading the calendar again is not an undo step');
  assert.notEqual(local(v2.proposal.blocks[0].start), '14:00');
  assert.equal((await s.drafts.confirm(draft.id, draft.version, draft.token)).error, 'stale');
  assert.equal(s.writes(), 0);
  assert.equal((await s.drafts.confirm(v2.id, v2.version, v2.token)).draft.status, 'done');
});

test('6 same-name calendars, a read-only one, offline and an incomplete read are each told apart; nothing is guessed or claimed', async () => {
  const twins = [{ id: 'a', name: 'Family' }, { id: 'b', name: 'Family' }, { id: 'w', name: 'Work', readOnly: true }];
  assert.equal(pickTarget(twins, 'family').ask.length, 2);
  assert.equal(pickTarget(twins, 'work').readOnly.id, 'w');
  assert.equal(pickTarget(twins, 'school').none, true);
  const slot = { kind: 'slot', title: 'Read', minutes: 30, day: TUE };

  const ro = setup();
  const d1 = (await preview(ro, slot, { target: 'work' })).draft;
  assert.equal((await ro.drafts.confirm(d1.id, d1.version, d1.token)).error, 'read_only');

  const off = setup();
  const d2 = (await preview(off, slot)).draft;
  off.calendar.set({ offline: true });
  const r2 = await off.drafts.confirm(d2.id, d2.version, d2.token);
  assert.equal(r2.error, 'offline');
  assert.equal(r2.draft.status, 'preview', 'the draft is kept');

  const part = setup();
  part.calendar.set({ partialRead: true });
  const d3 = (await preview(part, slot)).draft;
  assert.equal(d3.checked, false, 'a part read is not taken as free time');
  part.calendar.set({ partialRead: false });
  assert.equal((await part.drafts.confirm(d3.id, d3.version, d3.token)).error, 'unchecked');

  for (const x of [ro, off, part]) { assert.equal(x.writes(), 0); assert.ok(!x.events().some((e) => e.by === 'planner')); }
});

test('7 meetings with guests and repeating events are out of scope; unrelated events never move', async () => {
  const s = setup();
  const { busy } = await preview(s, { kind: 'slot', title: 'x', minutes: 15, day: TUE });
  assert.equal(outOfScope(planPreview({ intent: { kind: 'move', itemId: 'team', to: '17:00', day: TUE }, now: NOW, timeZone: TZ, busy }), busy), 'meeting');
  assert.equal(outOfScope(planPreview({ intent: { kind: 'move', itemId: 'gym', to: '09:00', day: TUE }, now: NOW, timeZone: TZ, busy }), busy), 'repeating');
  const { draft } = await preview(s, { kind: 'move', itemId: 'review', to: '16:30', day: TUE });
  assert.equal(outOfScope(draft.proposal, busy), null);
  assert.deepEqual(draft.proposal.blocks.map((b) => b.id), ['review']);
  await s.drafts.confirm(draft.id, draft.version, draft.token);
  for (const e of EVENTS.filter((x) => x.id !== 'review')) assert.equal(s.events().find((x) => x.id === e.id).start, e.start);
});

test('8 not enough time: the valid part is kept, the gap is said, rest blocks are never taken, and a broken subset is not written', async () => {
  const s = setup();
  const { draft } = await preview(s, { kind: 'deadline', title: 'Essay', due: at('2026-12-07', '13:00'), steps: [{ title: 'Read', minutes: 240 }, { title: 'Write', minutes: 240 }, { title: 'Check', minutes: 120 }] });
  assert.ok(draft.proposal.notes.some((n) => n.code === 'steps_partial' || n.code === 'steps_shortened'));
  const yoga = EVENTS.find((e) => e.id === 'yoga');
  assert.ok(draft.proposal.blocks.every((b) => !(Date.parse(b.start) < Date.parse(yoga.end) && Date.parse(b.end) > Date.parse(yoga.start))));
  // A move whose group cannot all follow offers only answers that keep the order.
  const store = memoryStore();
  const day = '2026-12-12';
  const cal = fakeCalendar(store, { events: [
    { id: 's', title: 'Shopping', start: at(day, '09:30'), end: at(day, '10:30'), group: 'g' },
    { id: 'c', title: 'Cooking', start: at(day, '11:00'), end: at(day, '12:00'), group: 'g' },
    { id: 'l', title: 'Lunch', start: at(day, '12:00'), end: at(day, '13:30'), group: 'g' },
  ] });
  const drafts = createDrafts(store, cal);
  const { events } = await cal.list(...range);
  const p = planPreview({ intent: { kind: 'move', itemId: 's', to: '14:00' }, now: NOW, timeZone: TZ, busy: events });
  for (const c of p.choices) {
    const sorted = [...c.blocks].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).map((b) => b.id);
    assert.deepEqual(sorted, c.ids.map((id) => id), 'each answer keeps the plan in order');
  }
  const d = drafts.start({ request: 'x', proposal: p, checked: true, target: 'personal', basis: Object.fromEntries(events.map((e) => [e.id, { version: e.version, start: e.start, end: e.end }])), seen: events }).draft;
  const one = p.choices.find((c) => c.ids.length === 1);
  const r = await drafts.confirm(d.id, d.version, d.token, { pick: 1 });
  assert.deepEqual(r.draft.ops.map((o) => o.eventId), one.ids);
  assert.equal(cal.peek().events.find((e) => e.id === 'c').start, at(day, '11:00'), 'what was not chosen is not written');
});

test('9 only the confirm on the latest preview writes; old tools, callbacks and chat text cannot', async () => {
  const s = setup();
  const { draft } = await preview(s, { kind: 'slot', title: 'Read', minutes: 30, day: TUE });
  assert.equal((await s.drafts.confirm(draft.id, draft.version, undefined)).error, 'stale');
  assert.equal((await s.drafts.confirm(draft.id, draft.version - 1, draft.token)).error, 'stale');
  assert.equal((await s.drafts.confirm('someone-else', 1, draft.token)).error, 'gone');
  for (const text of ['yes, add it', 'ok go ahead', 'confirm']) {
    const r = await askRoute({ text, timeZone: TZ, now: NOW, proposal: draft.proposal }, { env: {}, fetch: () => { throw new Error('offline'); } });
    assert.equal(r.body.proposal, null, text);
  }
  assert.equal(s.writes(), 0);
  assert.equal(s.drafts.current().status, 'preview');
});

// ---- saving and other devices ----

test('10 after a reload or in another window the latest draft is the one that counts; a draft that cannot be read back is said', async () => {
  const s = setup();
  const { draft, busy } = await preview(s, TWO);
  const other = createDrafts(s.store, s.calendar); // the page opened again
  assert.equal(other.current().version, draft.version);
  const v2 = other.edit(draft.id, draft.version, moveTo(draft, busy, 'slot-2', at(TUE, '20:00'))).draft;
  assert.equal((await s.drafts.confirm(draft.id, draft.version, draft.token)).error, 'stale', 'the old message cannot confirm');
  assert.equal((await s.drafts.confirm(v2.id, v2.version, v2.token)).draft.status, 'done');
  s.store.set('planner.draft', { broken: true });
  assert.deepEqual(s.drafts.current(), { lost: true });
});

test('11 two windows, a double tap, a late answer: only the current version commits, and only once', async () => {
  const s = setup();
  const a = s.drafts, b = createDrafts(s.store, s.calendar);
  const { draft, busy } = await preview(s, TWO);
  const late = moveTo(draft, busy, 'slot-2', at(TUE, '20:00'));
  const v2 = a.edit(draft.id, draft.version, moveTo(draft, busy, 'slot-1', at(TUE, '16:15'))).draft;
  assert.equal(b.edit(draft.id, draft.version, late).error, 'stale', 'an answer for an older version does not overwrite');
  const [x, y] = await Promise.all([a.confirm(v2.id, v2.version, v2.token), b.confirm(v2.id, v2.version, v2.token)]);
  assert.ok([x, y].some((r) => r.draft?.status === 'done'));
  assert.equal(s.writes(), 2);
  assert.equal((await a.confirm(v2.id, v2.version, v2.token)).repeated, true);
  assert.equal(s.writes(), 2);
  assert.equal(s.events().filter((e) => e.by === 'planner').length, 2);
});

test('12 a change in the calendar after the preview stops the write; the outside change is kept', async () => {
  const s = setup();
  const m = (await preview(s, { kind: 'move', itemId: 'review', to: '16:30', day: TUE })).draft;
  s.calendar.editOutside('review', { start: at(TUE, '13:00'), end: at(TUE, '14:00') });
  const r = await s.drafts.confirm(m.id, m.version, m.token);
  assert.equal(r.error, 'changed');
  assert.equal(r.draft.status, 'stale');
  assert.equal(s.events().find((e) => e.id === 'review').start, at(TUE, '13:00'));

  const c = (await preview(s, { kind: 'slot', title: 'Read', minutes: 30, day: TUE })).draft;
  const b = c.proposal.blocks[0];
  s.calendar.addOutside({ id: 'dentist', title: 'Dentist', start: b.start, end: b.end });
  assert.equal((await s.drafts.confirm(c.id, c.version, c.token)).error, 'changed');

  const g = (await preview(s, { kind: 'move', itemId: 'review', to: '16:30', day: TUE })).draft;
  s.calendar.removeOutside('review');
  assert.equal((await s.drafts.confirm(g.id, g.version, g.token)).error, 'changed');
  const h = (await preview(s, { kind: 'slot', title: 'Walk', minutes: 30, day: TUE })).draft;
  s.calendar.set({ connected: false }); // access taken back
  assert.equal((await s.drafts.confirm(h.id, h.version, h.token)).error, 'not_connected');
  assert.equal(s.writes(), 0);
});

// ---- compatibility and recovery ----

test('13 a plain Ask sentence with no draft behaves as before; old messages get no new right to write', async () => {
  const s = setup();
  const noKey = { env: {}, fetch: () => { throw new Error('offline'); } };
  const r = await askRoute({ text: 'Had hotpot last night, it was great', timeZone: TZ, now: NOW }, noKey);
  assert.equal(r.body.proposal, null);
  assert.equal(r.body.reply, "Can't plan that");
  assert.equal(s.drafts.current(), null);
  const first = (await preview(s, { kind: 'slot', title: 'Read', minutes: 30, day: TUE })).draft;
  const second = (await preview(s, { kind: 'slot', title: 'Walk', minutes: 30, day: TUE })).draft;
  assert.equal((await s.drafts.confirm(first.id, first.version, first.token)).error, 'gone');
  assert.equal((await s.drafts.confirm(second.id, second.version, second.token)).draft.status, 'done');
  assert.equal(s.events().filter((e) => e.by === 'planner').map((e) => e.title).join(), 'Walk');
});

test('14 three writes: one done, one failed, one unanswered; each is shown, done is not repeated, unanswered is looked up first', async () => {
  const s = setup();
  const three = { ...TWO, also: [{ title: 'Read', minutes: 30 }, { title: 'Stretch', minutes: 15 }] };
  const { draft } = await preview(s, three);
  assert.equal(draft.proposal.blocks.length, 3);
  // Write 1 lands. Write 2 fails. Write 3 lands but its answer is lost.
  const orig = s.calendar.create;
  let calls = 0;
  s.calendar.create = async (...a) => {
    calls += 1;
    if (calls === 2) s.calendar.failNext('create', 'fail');
    if (calls === 3) s.calendar.failNext('create', 'unknown', true);
    return orig(...a);
  };
  const r = await s.drafts.confirm(draft.id, draft.version, draft.token);
  s.calendar.create = orig;
  assert.deepEqual(r.draft.ops.map((o) => o.status), ['done', 'failed', 'unknown']);
  assert.equal(r.draft.status, 'unknown');
  assert.equal(s.writes(), 2); // the first and the third landed
  const again = await s.drafts.retry(draft.id);
  assert.deepEqual(again.draft.ops.map((o) => o.status), ['done', 'done', 'done']);
  assert.equal(again.draft.status, 'done');
  assert.equal(s.writes(), 3, 'only the failed one was written again');
  const made = s.events().filter((e) => e.by === 'planner').map((e) => e.title).sort();
  assert.deepEqual(made, ['Read', 'Stretch', 'Write the plan']);
});

test('15 Not now leaves the calendar alone; after a write there is no draft undo to pretend a rollback', async () => {
  const s = setup();
  const before = s.events();
  const d = (await preview(s, { kind: 'slot', title: 'Read', minutes: 30, day: TUE })).draft;
  assert.equal(s.drafts.discard(d.id).draft.status, 'discarded');
  assert.deepEqual(s.events(), before);
  assert.equal(s.writes(), 0);
  const { draft, busy } = await preview(s, TWO);
  const v2 = s.drafts.edit(draft.id, draft.version, moveTo(draft, busy, 'slot-1', at(TUE, '16:15'))).draft;
  const done = (await s.drafts.confirm(v2.id, v2.version, v2.token)).draft;
  assert.equal(done.status, 'done');
  assert.equal(s.drafts.undo(done.id, done.version).error, 'nothing');
  assert.equal(s.drafts.edit(done.id, done.version, draft.proposal).error, 'closed');
  assert.equal(s.events().filter((e) => e.by === 'planner').length, 2);
});

// ---- found in review ----

test('a guest or a repeat added outside the app is still refused at confirm, with nothing moved', async () => {
  for (const patch of [{ attendees: ['Mia'] }, { recurrence: 'weekly' }]) {
    const s = setup();
    s.calendar.editOutside('review', patch);
    // planned again after the change, so the version matches: only the out-of-scope check can stop it
    const { draft } = await preview(s, { kind: 'move', itemId: 'review', to: '17:00' });
    const r = await s.drafts.confirm(draft.id, draft.version, draft.token);
    assert.equal(r.error, patch.attendees ? 'meeting' : 'repeating');
    assert.equal(s.writes(), 0);
  }
});

test('a draft replaced by another tab while its confirm was checking never writes and never comes back', async () => {
  const s = setup();
  const { draft: x } = await preview(s, { kind: 'slot', title: 'Read', minutes: 30, day: TUE });
  // while X's confirm reads the calendar, another tab opens draft Y (also version 1, also a preview)
  const list = s.calendar.list.bind(s.calendar);
  let y, once = true;
  s.calendar.list = async (...a) => {
    const out = await list(...a);
    if (once) { once = false; y = (await preview(s, { kind: 'slot', title: 'Stretch', minutes: 30, day: TUE })).draft; }
    return out;
  };
  const r = await s.drafts.confirm(x.id, x.version, x.token);
  assert.ok(r.repeated);
  assert.equal(s.writes(), 0);
  assert.equal(s.drafts.current().id, y.id);
  assert.equal(s.drafts.current().proposal.blocks[0].title, 'Stretch');
});

test('a write left half-done when the page closed can be finished, and nothing lands twice', async () => {
  const s = setup();
  const { draft } = await preview(s, TWO);
  const r = await s.drafts.confirm(draft.id, draft.version, draft.token);
  assert.equal(r.draft.status, 'done');
  // as if the page closed mid-write: the first item landed, the draft still says writing
  s.store.set('planner.draft', { ...r.draft, status: 'writing', ops: r.draft.ops.map((o, i) => (i ? { ...o, status: 'pending' } : o)) });
  const again = await s.drafts.retry(draft.id);
  assert.equal(again.draft.status, 'done');
  assert.equal(s.events().filter((e) => e.by === 'planner').length, 2);
});
