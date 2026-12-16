// Ask panel and plan card. The server plans. The page keeps the draft (drafts.mjs) and talks to the
// person's calendar through a connector; here that is the simulated calendar in calendar.mjs, kept in this
// browser. Nothing reaches the calendar until Add is tapped on the latest preview.
import { fakeCalendar } from './calendar.mjs';
import { createDrafts, outOfScope, pickTarget } from './drafts.mjs';

const $ = (id) => document.getElementById(id);
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const NOTES = {
  window_full: () => 'Next free time',
  nothing_free: () => 'Nothing free in 30 days',
  steps_shortened: () => 'Shorter sessions',
  steps_partial: (n) => `Only ${n.placed} of ${n.total} fit`,
  due_assumed: (n) => `Due ${day(n.due)}, ${time(n.due)}?`,
  due_passed: () => 'Already passed',
  no_room_for_change: () => 'No room',
  move_not_free: () => "Can't go there",
  no_other_time: () => 'No other time',
  time_passed: () => 'Already passed',
  not_all_fit: () => 'Some stay put',
  not_placed: (n) => `No time for ${n.title}`,
};

const fmt = (opts) => new Intl.DateTimeFormat(undefined, { timeZone: tz, ...opts });
const time = (iso) => fmt({ hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
const day = (iso) => fmt({ weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
const shortDay = (iso) => `${fmt({ weekday: 'short' }).format(new Date(iso))} ${fmt({ day: 'numeric' }).format(new Date(iso))}`;
const range = (a, b) => fmt({ hour: 'numeric', minute: '2-digit' }).formatRange(new Date(a), new Date(b));
const dayKey = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(iso));
const minuteOf = (iso) => {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)).split(':').map(Number);
  return h * 60 + m;
};
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };

// --- the calendar and the draft --------------------------------------------------------------
const store = {
  get: (k) => { const v = localStorage.getItem(k); if (v === null) return undefined; try { return JSON.parse(v); } catch { return {}; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};
const declined = () => { const v = store.get('planner.declined'); return Array.isArray(v) ? v : []; };
let cal = null, drafts = null;
let known = []; // what Ask read from the calendar for the open card
let view = { note: '', noteAction: null }; // the last thing that happened to the card

// The demo calendar is the sample week, once, in this browser. Work items sit on a read-only work
// calendar, repeat on weekdays; the call with Mia has a guest.
async function ensureCalendar() {
  if (cal) return;
  if (!store.get('calendar')) {
    const { busy } = await post('/api/ask/week', { timeZone: tz });
    const events = busy.map((e) => ({
      ...e,
      ...(e.title === 'Work' ? { calendarId: 'work', recurrence: 'weekdays' } : {}),
      ...(e.title === 'Call with Mia' ? { attendees: ['Mia'] } : {}),
    }));
    fakeCalendar(store, { calendars: [{ id: 'personal', name: 'Personal', primary: true }, { id: 'work', name: 'Work', readOnly: true }], events });
  }
  cal = fakeCalendar(store);
  drafts = createDrafts(store, cal);
  trouble(new URLSearchParams(location.search).get('calendar'));
}

// For trying the hard cases by hand and in the browser checks: ?calendar=signed-out, offline, partial,
// read-only, twins, fail or unknown (the next write fails, or lands without an answer).
function trouble(kind) {
  if (!kind || store.get('planner.trouble') === kind) return;
  store.set('planner.trouble', kind);
  if (kind === 'signed-out') cal.set({ connected: false });
  if (kind === 'offline') cal.set({ offline: true });
  if (kind === 'partial') cal.set({ partialRead: true });
  if (kind === 'read-only') cal.setCalendars(cal.peek().calendars.map((c) => ({ ...c, readOnly: true })));
  if (kind === 'twins') cal.setCalendars([...cal.peek().calendars, { id: 'fam-1', name: 'Family', account: 'home' }, { id: 'fam-2', name: 'Family', account: 'school' }]);
  if (kind === 'fail') cal.failNext('*', 'fail');
  if (kind === 'unknown') cal.failNext('*', 'unknown', true);
}

/** What Ask may plan against: the next month, or nothing (and not checked) when it cannot read it all. */
async function readCalendar() {
  const st = cal.status();
  if (!st.connected) return { events: [], checked: false, reason: 'not_connected' };
  if (st.offline) return { events: [], checked: false, reason: 'offline' };
  const r = await cal.list(new Date().toISOString(), new Date(Date.now() + 31 * 86_400_000).toISOString());
  return { events: r.events, checked: r.complete, reason: r.complete ? null : 'incomplete' };
}
const draftFacts = (read, proposal) => ({
  checked: read.checked,
  coverage: read.reason ?? 'full',
  // A move starts from the event as the calendar holds it now.
  basis: Object.fromEntries(read.events.filter((e) => proposal.blocks.some((b) => b.id === e.id)).map((e) => [e.id, { version: e.version, start: e.start, end: e.end }])),
  seen: read.events.map((e) => ({ id: e.id, version: e.version })),
});

async function post(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'request failed');
  return data;
}

// --- the day name over each day's rows on the card -----------------------------------------------
const dayName = (dk, blocks) => el('p', 'day-name', shortDay(blocks.find((b) => dayKey(b.start) === dk).start));

// --- the week on the page: busy, added, and the open plan (dashed) -----------
const DAYTIME = [9 * 60, 21 * 60]; // as in the planner: earlier or later is used only when needed
const FROM = 7 * 60, SPAN = 17 * 60; // 07:00-24:00, the hours Ask plans in
// Seven local dates from today, counted on the calendar so a DST day is never skipped.
const addKey = (k, n) => new Date(Date.parse(`${k}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekKeys = () => { const t = dayKey(new Date().toISOString()); return Array.from({ length: 7 }, (_, i) => addKey(t, i)); };
const keyLabel = (k, o) => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', ...o }).format(new Date(`${k}T12:00:00Z`));
const hourLabel = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
const pct = (m) => `${(Math.min(Math.max(m - FROM, 0), SPAN) / SPAN) * 100}%`;

function weekItem(b, cls, label = b.title) {
  label = String(label || 'Busy').split(': ').pop(); // "Signed lease: main work" shows "main work"
  const n = el('div', `wk-item ${cls}`);
  const a = minuteOf(b.start), z = dayKey(b.end) === dayKey(b.start) ? minuteOf(b.end) : 24 * 60;
  n.style.top = pct(a);
  n.style.height = `calc(${(Math.max(Math.min(z, FROM + SPAN) - Math.max(a, FROM), 15) / SPAN) * 100}% - 2px)`;
  if (z - a < 60) n.classList.add('short');
  n.append(el('b', '', label), el('span', '', time(b.start).replace(':00', '')));
  n.title = `${b.title || 'Busy'} · ${range(b.start, b.end)}`;
  return n;
}

function drawWeek() {
  const keys = weekKeys(), today = keys[0];
  $('week-head').replaceChildren(el('span'), ...keys.map((k, i) => {
    const h = el('div', `wk-day${i ? '' : ' today'}`, keyLabel(k, { weekday: 'short' }));
    h.append(el('b', '', keyLabel(k, { day: 'numeric' })));
    return h;
  }));
  $('week-hours').replaceChildren(...[8, 10, 12, 14, 16, 18, 20, 22].map((h) => { const t = el('span', '', hourLabel(h)); t.style.top = pct(h * 60); return t; }));
  // The week is the person's own calendar as it is now; the open preview is drawn over it, dashed.
  const d = drafts?.current();
  const open = d && !d.lost && d.status === 'preview' ? d : null;
  const plan = open?.proposal.blocks ?? [];
  const planIds = new Set(plan.map((b) => b.id));
  const events = (cal?.peek().events ?? []).filter((e) => !planIds.has(e.id));
  const drag = open && (open.proposal.kind === 'deadline' || (open.proposal.kind === 'slot' && plan.length > 1)) ? (b, start) => change({ type: 'move', blockId: b.id, start }) : null;
  $('week-grid').replaceChildren(...keys.map((k, col) => {
    const c = el('div', `wk-col${k === today ? ' today' : ''}`);
    c.dataset.col = col;
    for (const b of events.filter((x) => dayKey(x.start) === k)) c.append(weekItem(b, b.by === 'planner' ? 'added' : 'busy'));
    for (const b of plan) {
      const from = open.basis?.[b.id];
      if (from && dayKey(from.start) === k) c.append(weekItem({ ...b, ...from }, 'ghost'));
      if (dayKey(b.start) !== k) continue;
      const n = weekItem(b, 'proposed');
      if (drag) dragOnWeek(n, b, drag);
      c.append(n);
    }
    const nowMin = minuteOf(new Date().toISOString());
    if (k === today && nowMin >= FROM && nowMin <= FROM + SPAN) { const line = el('i', 'wk-now'); line.style.top = pct(nowMin); c.append(line); }
    return c;
  }));
  // Steps of the open plan that fall after the seven days shown.
  const later = plan.filter((b) => dayKey(b.start) > keys[6]);
  $('week-more').textContent = later.length ? `Later: ${later.map((b) => shortDay(b.start)).join(', ')}` : '';
}

// Drag a proposed step up, down or to another day; it lands on the 15-minute grid.
function dragOnWeek(n, b, onDrop) {
  n.classList.add('drag');
  n.title += ' · drag to move';
  n.onpointerdown = (e) => {
    e.preventDefault();
    n.setPointerCapture(e.pointerId);
    n.classList.add('dragging');
    const grid = $('week-grid').getBoundingClientRect(), colW = grid.width / 7;
    const x0 = e.clientX, y0 = e.clientY, top0 = n.offsetTop;
    let minutes = 0, days = 0;
    n.onpointermove = (m) => {
      minutes = Math.round((((m.clientY - y0) / grid.height) * SPAN) / 15) * 15;
      days = Math.round((m.clientX - x0) / colW);
      n.style.top = `${top0 + (minutes / SPAN) * grid.height}px`;
      n.style.transform = `translateX(${days * colW}px)`;
      n.querySelector('span').textContent = time(new Date(Date.parse(b.start) + days * 86_400_000 + minutes * 60_000).toISOString()).replace(':00', '');
    };
    n.onpointerup = () => {
      n.onpointermove = n.onpointerup = null;
      n.classList.remove('dragging');
      if (minutes || days) onDrop(b, new Date(Date.parse(b.start) + days * 86_400_000 + minutes * 60_000).toISOString());
      else drawWeek();
    };
  };
}

// Rest is kept where it can be, never enforced: when a time sits over something, over a meal, right
// against another event, or early or late, the row says so in one word and the person decides.
const MEALS = [[7 * 60 + 30, 8 * 60, 'Breakfast'], [12 * 60, 13 * 60, 'Lunchtime'], [18 * 60 + 30, 19 * 60 + 30, 'Dinnertime']];
const GAP = 15 * 60000;
function mark(b, busy, asked) {
  const s = Date.parse(b.start), e = Date.parse(b.end), a = minuteOf(b.start), z = a + (e - s) / 60000;
  const near = (g) => busy.some((x) => x.id !== b.id && s < Date.parse(x.end) + g && e > Date.parse(x.start) - g);
  if (near(0)) return 'Overlaps';
  // A time the user named is theirs: not flagged for a meal, as early or as late.
  const meal = !asked && MEALS.find(([x, y]) => a < y && z > x);
  if (meal) return meal[2];
  if (near(GAP)) return 'Back-to-back';
  if (asked) return '';
  return a < DAYTIME[0] ? 'Early' : z > DAYTIME[1] ? 'Late' : '';
}

// The card stands on its own, without a week beside it: each day lists what was already there, quietly,
// with what Ask adds or moves in between, in time order.
function dayRows(dk, blocks, busy, row) {
  const ids = new Set(blocks.map((b) => b.id).filter(Boolean));
  const mine = blocks.filter((b) => dayKey(b.start) === dk).map((b) => ({ b, at: Date.parse(b.start), li: () => row(b) }));
  const had = busy.filter((x) => dayKey(x.start) === dk && !ids.has(x.id)).map((x) => ({ at: Date.parse(x.start), li: () => {
    const li = el('li', 'had');
    li.append(el('span', 'when', range(x.start, x.end)), el('span', 'title', x.title || 'Busy'));
    return li;
  } }));
  const rows = el('ul', 'rows');
  for (const r of [...had, ...mine].sort((a, z) => a.at - z.at)) rows.append(r.li());
  return rows;
}
const newRow = (b) => { const li = el('li', 'new'); li.append(el('span', 'when', range(b.start, b.end)), el('span', 'title', b.title)); return li; };

const button = (text, cls, onclick, label) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; if (label) b.setAttribute('aria-label', label); return b; };

// --- the card: one draft, as text ------------------------------------------------------------
const RESULT = { done: (kind) => (kind === 'move' ? 'Moved' : 'Added'), failed: () => 'Failed', unknown: () => 'Not sure', pending: () => 'Not sent' };
const NOT_READ = { not_connected: 'Calendar not connected: clashes not checked', offline: 'Offline: clashes not checked', incomplete: "Couldn't read all of your calendar: may clash" };

const lockedTarget = (d) => cal.peek().calendars.find((c) => c.id === d.target)?.readOnly;

// What this preview would do, said once: nothing is written yet, how many, and where.
function summary(d) {
  const n = d.proposal.blocks.length, move = d.proposal.kind === 'move';
  if (!d.checked) return NOT_READ[d.coverage] ?? NOT_READ.not_connected;
  if (lockedTarget(d)) return `${d.targetName} is read-only: nothing can be added`;
  return `Not added yet: ${move ? 'moves' : 'adds'} ${n} ${move ? 'in' : 'to'} ${d.targetName ?? 'your calendar'} when you tap ${move ? 'Move' : 'Add'}`;
}

function card(d) {
  const root = el('div', 'plan');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Plan');
  const p = d.proposal, move = p.kind === 'move', open = d.status === 'preview';
  root.append(el('p', 'lead', d.lead ?? ''));
  const asked = p.window?.after || p.window?.before;
  const result = new Map((d.ops ?? []).map((o) => [o.type === 'update' ? o.eventId : `${o.start}|${o.title}`, o]));
  const shown = d.ops && move ? p.blocks.filter((b) => d.ops.some((o) => o.eventId === b.id)) : p.blocks;
  for (const dk of [...new Set(shown.map((b) => dayKey(b.start)))].slice(0, 4)) {
    const group = el('div', 'day');
    // What this draft wrote is its own rows, not "already there".
    const had = known.filter((e) => !(d.ops ?? []).some((o) => o.eventId === e.id || (o.start === e.start && o.title === e.title && e.by === 'planner')));
    group.append(dayName(dk, shown), dayRows(dk, shown, had, (b) => {
      const li = newRow(b);
      const op = result.get(move ? b.id : `${b.start}|${b.title}`);
      const tag = op ? RESULT[op.status](p.kind) : open ? mark(b, known, asked) : '';
      if (tag) li.append(el('span', `tag${op && op.status !== 'done' ? ' bad' : ''}`, tag));
      // Without a week beside the card, the old time is said once: "was 9:30 – 10:30 AM", as the calendar holds it.
      const from = d.basis?.[b.id];
      if (from) li.append(el('span', 'was', `was ${dayKey(from.start) === dayKey(b.start) ? '' : `${shortDay(from.start)} `}${range(from.start, from.end)}`));
      return li;
    }));
    root.append(group);
  }
  for (const n of p.notes) root.append(el('p', 'note', NOTES[n.code]?.(n) ?? ''));
  if (open) root.append(el('p', 'note summary', summary(d)));
  if (view.note) {
    const s = el('p', 'status', view.note);
    if (view.noteAction) s.append(button(view.noteAction[0], 'pill', view.noteAction[1]));
    root.append(s);
  }
  root.append(actions(d));
  return root;
}

function actions(d) {
  const a = el('div', 'actions');
  const p = d.proposal, n = p.blocks.length;
  if (d.status === 'preview' && n) {
    if (d.coverage === 'not_connected' && !cal.status().connected) a.append(button('Connect calendar', 'primary', connect));
    else if (!lockedTarget(d)) {
      const labels = p.kind === 'move' ? ['Move it', `Move all ${n}`] : ['Add', `Add all ${n}`];
      a.append(button(labels[n > 1 ? 1 : 0], 'primary', () => confirm(p.kind === 'move' ? n : undefined)));
    }
    if (d.history.length) a.append(button('Undo change', '', undoChange));
    if (p.kind === 'slot' && n === 1) a.append(button('Another time', '', () => change({ type: 'another' })));
    a.append(button('Not now', 'quiet', notNow));
    return a;
  }
  if (d.status === 'writing') {
    // Left half-written (the page closed): finish it. Every write carries its key, so nothing lands twice.
    if (busyLock) a.append(el('p', 'status', 'Adding…'));
    else a.append(button('Check and finish', 'primary', retry));
    return a;
  }
  if (d.status === 'discarded' || d.status === 'replaced') { a.append(el('p', 'status', 'Not added')); return a; }
  if (d.ops) {
    const ok = d.ops.filter((o) => o.status === 'done').length, word = p.kind === 'move' ? 'moved' : 'added';
    const where = d.targetName ? ` ${p.kind === 'move' ? 'in' : 'to'} ${d.targetName}` : '';
    a.append(el('p', 'status', ok === d.ops.length ? `${word[0].toUpperCase()}${word.slice(1)}${where}` : `${ok} of ${d.ops.length} ${word}`));
    // Partly done or unanswered: finish the rest. Done items are never sent again; unanswered ones are looked up first.
    if (ok < d.ops.length) a.append(button(d.ops.some((o) => o.status === 'unknown') ? 'Check and finish' : 'Try the rest again', 'primary', retry));
  }
  return a;
}

function render() {
  queueMicrotask(drawWeek);
  const d = drafts?.current();
  const node = $('thread').querySelector('.card-slot');
  if (!node) return;
  if (!d || d.lost) { node.replaceChildren(); return; }
  const hadFocus = node.contains(document.activeElement), focused = hadFocus ? document.activeElement.textContent : null;
  node.replaceChildren(card(d));
  // Keep the keyboard in place: the same button, else the card's first button, else the Ask box.
  if (hadFocus) ([...node.querySelectorAll('button')].find((b) => b.textContent === focused) ?? node.querySelector('.actions button') ?? $('ask-input')).focus();
}
const note = (text, action = null) => { view = { note: text, noteAction: action }; render(); };

// What to say when an answer never came.
const noAnswer = () => (navigator.onLine ? 'No answer came back. Try again.' : "You're offline. Try again later.");

let busyLock = false;
async function guarded(work) {
  if (busyLock) return;
  busyLock = true;
  try { await work(); } catch { note(noAnswer()); } finally { busyLock = false; }
}

// A changed answer only lands on the version it was made for: a late one or one from another window does not.
function landed(r) {
  if (r.error === 'stale') note('Changed in another window. This is the latest.');
  else if (r.error) note('Unchanged');
  else view = { note: '', noteAction: null };
  render();
}

const change = (c) => guarded(async () => {
  const d = drafts.current();
  const { proposal } = await post('/api/ask/replan', { proposal: d.proposal, change: c, busy: known });
  landed(drafts.edit(d.id, d.version, proposal));
});
const undoChange = () => guarded(async () => { const d = drafts.current(); landed(drafts.undo(d.id, d.version)); });
const notNow = () => guarded(async () => { const d = drafts.current(); drafts.discard(d.id); view = { note: '', noteAction: null }; render(); });

// Plans the same sentence again on what the calendar holds now, as a new version of the same draft.
async function checkAgain(d, then) {
  const read = await readCalendar();
  known = read.events;
  if (!read.checked) return note("Still couldn't read all of your calendar. Nothing added.");
  const data = await post('/api/ask', { text: d.request, timeZone: tz, busy: read.events, declined: declined() });
  if (!data.proposal) return note('Ask again');
  const r = drafts.refresh(d.id, d.version, data.proposal, { lead: data.reply, ...draftFacts(read, data.proposal) });
  if (r.error) return landed(r);
  note(then);
}

// Connecting is not a confirm: Ask reads the calendar, plans again, and the person taps Add on that.
const connect = () => guarded(async () => {
  cal.set({ connected: true });
  await checkAgain(drafts.current(), 'Calendar checked. Tap Add to add it.');
});

const confirm = (pick) => guarded(async () => {
  const d = drafts.current();
  view = { note: '', noteAction: null };
  render();
  const r = await drafts.confirm(d.id, d.version, d.token, { pick });
  const name = d.targetName ?? 'This calendar';
  const said = {
    not_connected: ['Calendar not connected. Nothing added.', ['Connect', connect]],
    offline: ["You're offline. Nothing added."],
    read_only: [`${name} is read-only. Nothing added.`],
    no_target: ['That calendar is gone. Nothing added.'],
    incomplete: ["Couldn't read all of your calendar. Nothing added."],
    stale: ['Changed in another window. This is the latest.'],
    gone: ['This plan is gone. Ask again.'],
    busy: ['Still adding the last plan.'],
    meeting: [`${OUT_OF_SCOPE.meeting}. Nothing moved.`],
    repeating: [`${OUT_OF_SCOPE.repeating}. Nothing moved.`],
  }[r.error];
  if (said) { note(...said); return; }
  if (r.error === 'unchecked') { await checkAgain(d, 'Calendar checked. Tap Add to add it.'); return; }
  if (r.error === 'changed') {
    // Something changed in the calendar since the preview: plan again from scratch; nothing was written.
    const read = await readCalendar();
    known = read.events;
    const data = await post('/api/ask', { text: d.request, timeZone: tz, busy: read.events, declined: declined() });
    if (data.proposal) drafts.start({ request: d.request, lead: data.reply, proposal: data.proposal, target: d.target, targetName: d.targetName, ...draftFacts(read, data.proposal) });
    note('Your calendar changed. Planned again. Nothing added yet.');
    return;
  }
  // A move: the parts not taken are not asked about again.
  if (r.draft?.proposal.kind === 'move' && r.draft.ops) {
    const taken = new Set(r.draft.ops.map((o) => o.eventId));
    store.set('planner.declined', [...declined(), ...r.draft.proposal.blocks.filter((b) => !taken.has(b.id)).map((b) => b.id)]);
  }
  known = (await readCalendar()).events;
  render();
});

const retry = () => guarded(async () => {
  const r = await drafts.retry(drafts.current().id);
  if (r.error === 'not_connected') return note('Calendar not connected.', ['Connect', () => { cal.set({ connected: true }); retry(); }]);
  if (r.error === 'offline') return note("You're offline. Try again later.");
  known = (await readCalendar()).events;
  view = { note: '', noteAction: null };
  render();
});

// --- thread ---------------------------------------------------------------
function message(kind, text) {
  const m = el('div', `msg ${kind}`, text);
  $('thread').append(m);
  $('thread').scrollTop = $('thread').scrollHeight;
  return m;
}
const slot = () => { const n = el('div', 'card-slot'); $('thread').append(n); return n; };

// Words that only make sense as "go ahead" do not write: the button on the preview does.
const YES = /^\s*(yes|yep|yeah|ok(ay)?|sure|confirm(ed)?|do it|go ahead|add (it|them|all)|sounds good|looks good|perfect)\b[\s\w,.!]{0,24}$/i;
// "… on my Family calendar": the calendar to write to, never guessed.
const CALENDAR = /\s*\b(?:on|to|in|into)\s+(?:my |the )?([a-z]\w*(?: [a-z]\w*)?)\s+calendar\b/i;
const OUT_OF_SCOPE = { meeting: 'Meetings with guests stay as they are', repeating: 'Repeating events stay as they are' };

async function send(text, target) {
  text = text.trim();
  if (!text || busyLock) return;
  busyLock = true;
  // Only the current turn stays in Ask: your sentence and one card.
  $('thread').replaceChildren();
  message('user', text);
  const wait = message('reply thinking', '···');
  try {
    await ensureCalendar();
    const open = drafts.current();
    const keep = open && !open.lost && open.status === 'preview';
    const keepCard = () => { slot(); render(); };
    if (YES.test(text) && keep) { wait.remove(); message('reply', 'Tap Add to add it'); keepCard(); return; }

    // The calendar named in the sentence, if any.
    let request = text, chosen = target;
    const named = text.match(CALENDAR)?.[1];
    if (named && !chosen) {
      request = text.replace(CALENDAR, '');
      const calendars = cal.status().connected && !cal.status().offline ? await cal.calendars() : [];
      const t = pickTarget(calendars, named);
      wait.remove();
      if (t.ask) {
        const m = message('reply', `Which ${t.ask[0].name}?`);
        for (const c of t.ask) m.append(button(c.account ?? c.id, 'pill', () => { busyLock = false; send(text, c); }));
        return;
      }
      if (t.readOnly) { message('reply', `${t.readOnly.name} is read-only`); return; }
      if (t.none) { message('reply', calendars.length ? `No calendar called ${named}` : 'Connect your calendar first'); return; }
      chosen = t.target;
    } else if (named) request = text.replace(CALENDAR, '');
    if (!chosen) {
      const calendars = cal.status().connected && !cal.status().offline ? await cal.calendars() : cal.peek().calendars;
      chosen = pickTarget(calendars).target;
    }

    const read = await readCalendar();
    const data = await post('/api/ask', { text: request, timeZone: tz, busy: read.events, proposal: keep && open.proposal.kind === 'deadline' ? open.proposal : undefined, declined: declined() });
    wait.remove();
    if (!data.proposal) { message('reply', data.reply); if (keep) keepCard(); return; }
    const why = outOfScope(data.proposal, read.events);
    if (why) { message('reply', OUT_OF_SCOPE[why]); if (keep) keepCard(); return; }
    known = read.events;
    view = { note: '', noteAction: null };
    // "The main work needs an hour more" changes the open plan: a new version of the same draft.
    const r = data.followUp && keep
      ? drafts.edit(open.id, open.version, data.proposal, { lead: data.reply, ...draftFacts(read, data.proposal) })
      : drafts.start({ request, lead: data.reply, proposal: data.proposal, target: chosen?.id, targetName: chosen?.name, ...draftFacts(read, data.proposal) });
    if (r.error === 'busy') { message('reply', 'Still adding the last plan'); return; }
    slot();
    render();
  } catch {
    wait.remove();
    message('reply', noAnswer());
    if (!$('ask-input').value) $('ask-input').value = text; // ready to send once more
  } finally { busyLock = false; }
}

function openAsk(focus = true) {
  $('ask').hidden = false;
  $('ask').parentElement.classList.remove('solo');
  $('ask-open').hidden = true;
  if (focus) $('ask-input').focus();
}
function closeAsk() {
  $('ask').hidden = true;
  $('ask').parentElement.classList.add('solo');
  $('ask-open').hidden = false;
  $('ask-open').focus();
}

// Back on the page (a reload, or the page opened again): the last draft as it was saved, or a word that it is gone.
async function restore() {
  await ensureCalendar();
  const d = drafts.current();
  if (!d) return;
  if (d.lost) { message('reply', "Your last plan couldn't be restored. Ask again."); store.set('planner.draft', null); return; }
  if (!['preview', 'writing', 'done', 'partial', 'unknown'].includes(d.status)) return;
  known = (await readCalendar()).events;
  message('user', d.request);
  slot();
  if (d.status === 'writing') note("This plan was being added when the page closed. Check what's there.");
  render();
}

$('tz-name').textContent = tz;
$('ask-open').onclick = () => openAsk();
$('reset').onclick = () => { for (const k of Object.keys(localStorage)) if (k.startsWith('planner.') || k === 'calendar') localStorage.removeItem(k); location.href = location.pathname; };
$('ask-close').onclick = closeAsk;
$('ask-form').onsubmit = (e) => {
  e.preventDefault();
  if (busyLock) return; // keep what was typed until the last answer is in
  const v = $('ask-input').value; $('ask-input').value = ''; send(v);
};
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('ask').hidden ? openAsk() : $('ask-input').focus(); }
  if (e.key === 'Escape' && !$('ask').hidden) closeAsk();
});
// Another window changed the draft or the calendar: show what is saved now.
window.addEventListener('storage', (e) => {
  if (e.key !== 'planner.draft' && e.key !== 'calendar') return;
  if (!localStorage.getItem('calendar')) { location.reload(); return; } // started over elsewhere
  if (e.key === 'planner.draft') view = { note: '', noteAction: null };
  render(); drawWeek();
});
// The page opens in use: the week drawn, Ask open beside it.
drawWeek();
restore().then(drawWeek, () => message('reply', "Couldn't load your week. Reload to try again."));
openAsk(new URLSearchParams(location.search).has('ask'));
setInterval(drawWeek, 60_000); // keep the now line honest
