// Plan engine behind the Ask card. A caller sends an intent it has already
// understood (from a model, or from any host app's own agent), the user's busy
// times and time zone; the engine answers with blocks that stay a preview
// until the user adds them. Every rule is about the user's local clock.
//
// An instant is turned into "wall milliseconds" (the UTC number that shows the
// same date and time as the user's clock), planned with plain arithmetic, and
// turned back, so day windows and meals stay on local hours across DST.

const MIN = 60_000;
const DAY = 86_400_000;
const STEP = 15 * MIN;
export const GAP = 15 * MIN; // free time kept before and after anything already on the week
const HORIZON = 30 * DAY;
// Plans land between 07:00 and 23:00. An evening the user asks for (from 20:00) may run to midnight, never past it.
const WINDOW = [7 * 60, 23 * 60];
const EVENING = 20 * 60;
// Daytime is tried first: early mornings and late evenings are used only when the day has no room.
export const DAYTIME = [9 * 60, 21 * 60];
const AWAKE_END = 24 * 60;
const MEALS = [[7 * 60 + 30, 8 * 60], [12 * 60, 13 * 60], [18 * 60 + 30, 19 * 60 + 30]];
const DEFAULT_STEPS = [['first pass', 60], ['main work', 120], ['final check', 60]];
const SHRINK = [1, 0.5, 0.25];
export const MAX_STEPS = 5;
export const MAX_BUSY = 500;
export const DEFAULT_MINUTES = 30;

// ---- validation (no dependencies; throws PlanInputError) ----

export class PlanInputError extends Error {}
const fail = (m) => { throw new PlanInputError(m); };
const isIso = (v) => typeof v === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const isHm = (v) => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`));
const isTitle = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 120;
const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 80;
const isMinutes = (v, max = 480) => Number.isInteger(v) && v >= 5 && v <= max;

export function isTimeZone(v) {
  if (typeof v !== 'string' || !v || /^[+-]/.test(v)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: v }); return true; } catch { return false; }
}

function checkBusy(busy = []) {
  if (!Array.isArray(busy) || busy.length > MAX_BUSY) fail(`busy must be a list of at most ${MAX_BUSY} intervals`);
  return busy.map((b) => {
    if (!b || !isIso(b.start) || !isIso(b.end) || Date.parse(b.end) <= Date.parse(b.start)) fail('each busy interval needs start < end as ISO times with Z or an offset');
    // id and group are optional; group marks items that belong together (shopping, cooking, lunch).
    return { start: b.start, end: b.end, ...(typeof b.title === 'string' ? { title: b.title.slice(0, 240) } : {}), ...(isId(b.id) ? { id: b.id } : {}), ...(isId(b.group) ? { group: b.group } : {}) };
  });
}

function checkIntent(i) {
  if (!i || typeof i !== 'object') fail('intent is required');
  if (i.kind === 'slot') {
    if (!isTitle(i.title)) fail('intent.title is required');
    if (i.minutes !== undefined && !isMinutes(i.minutes)) fail('intent.minutes must be 5-480');
    if (i.day !== undefined && !isDate(i.day)) fail('intent.day must be YYYY-MM-DD');
    for (const k of ['after', 'before']) if (i[k] !== undefined && !isHm(i[k])) fail(`intent.${k} must be HH:MM`);
    // More than one thing in one sentence ("an hour to write the plan and half an hour to read"): `also`.
    if (i.also !== undefined && (!Array.isArray(i.also) || i.also.length > MAX_STEPS - 1 || !i.also.every((x) => isTitle(x?.title) && (x.minutes === undefined || isMinutes(x.minutes))))) fail(`intent.also must be up to ${MAX_STEPS - 1} items with title and minutes`);
    return { kind: 'slot', title: i.title.trim(), minutes: i.minutes, day: i.day, after: i.after, before: i.before, ...(i.also?.length ? { also: i.also.map((x) => ({ title: x.title.trim(), minutes: x.minutes })) } : {}) };
  }
  if (i.kind === 'deadline') {
    if (!isTitle(i.title)) fail('intent.title is required');
    if (!isIso(i.due)) fail('intent.due must be an ISO time with Z or an offset');
    if (i.steps !== undefined && (!Array.isArray(i.steps) || !i.steps.length || i.steps.length > MAX_STEPS || !i.steps.every((s) => isTitle(s?.title) && isMinutes(s?.minutes)))) fail(`intent.steps must be 1-${MAX_STEPS} steps with title and minutes`);
    return { kind: 'deadline', title: i.title.trim(), due: i.due, dueAssumed: Boolean(i.dueAssumed), steps: i.steps?.map((s) => ({ title: s.title.trim(), minutes: s.minutes })) };
  }
  if (i.kind === 'move') {
    if (!isId(i.itemId)) fail('intent.itemId is required');
    if (i.to !== undefined && !isHm(i.to)) fail('intent.to must be HH:MM');
    if (i.day !== undefined && !isDate(i.day)) fail('intent.day must be YYYY-MM-DD');
    if (i.by !== undefined && !(Number.isInteger(i.by) && Math.abs(i.by) <= 720 && i.by !== 0)) fail('intent.by must be minutes, up to 720 either way');
    if (i.to !== undefined && i.by !== undefined) fail('intent takes to or by, not both');
    if (i.to === undefined && i.by === undefined && i.day === undefined) fail('intent needs to, by or day');
    const declined = Array.isArray(i.declined) ? i.declined.filter(isId).slice(0, 100) : [];
    return { kind: 'move', itemId: i.itemId, to: i.to, by: i.by, day: i.day, declined };
  }
  return fail('intent.kind must be slot, deadline or move');
}

export function checkRequest(input) {
  if (!input || typeof input !== 'object') fail('body must be an object');
  if (!isIso(input.now)) fail('now must be an ISO time with Z or an offset');
  if (!isTimeZone(input.timeZone)) fail('timeZone must be an IANA name such as Europe/London');
  return { intent: checkIntent(input.intent), now: input.now, timeZone: input.timeZone, busy: checkBusy(input.busy) };
}

export function checkProposal(p) {
  if (!p || !['slot', 'deadline'].includes(p.kind) || !isTimeZone(p.timeZone) || !isIso(p.now) || !Array.isArray(p.blocks) || p.blocks.length > MAX_STEPS) fail('proposal is not a plan from this engine');
  if (p.due !== undefined && !isIso(p.due)) fail('proposal.due must be an ISO time');
  const blocks = p.blocks.map((b) => {
    if (!b || typeof b.id !== 'string' || !isTitle(b.title) || !isIso(b.start) || !isIso(b.end)) fail('proposal blocks need id, title, start and end');
    return { id: b.id, title: b.title, start: b.start, end: b.end, ...(Number.isInteger(b.step) ? { step: b.step } : {}) };
  });
  const skipped = Array.isArray(p.skipped) ? p.skipped.filter(isIso).slice(0, 20) : [];
  // The time window the slot was asked for ("after 8 tonight"), kept so "another time" stays inside it.
  const w = p.window && typeof p.window === 'object' ? p.window : {};
  const window = { ...(isDate(w.day) ? { day: w.day } : {}), ...(isHm(w.after) ? { after: w.after } : {}), ...(isHm(w.before) ? { before: w.before } : {}) };
  return { kind: p.kind, timeZone: p.timeZone, now: p.now, ...(p.due ? { due: p.due } : {}), ...(p.kind === 'slot' && Object.keys(window).length ? { window } : {}), blocks, notes: [], skipped };
}

function checkChange(c) {
  if (c?.type === 'another') return c;
  if ((c?.type === 'move' && isIso(c.start)) || (c?.type === 'more-time' && isMinutes(c.minutes, 240))) {
    if (typeof c.blockId !== 'string') fail('change.blockId is required');
    return c;
  }
  return fail('change.type must be another, move (with start) or more-time (with minutes)');
}

// ---- time zone ----

const formatters = new Map();
function offset(timeZone, utc) {
  let f = formatters.get(timeZone);
  if (!f) formatters.set(timeZone, (f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })));
  const p = Object.fromEntries(f.formatToParts(new Date(utc)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(utc / 1000) * 1000;
}
export const toWall = (tz, utc) => utc + offset(tz, utc);
export function fromWall(tz, wall) {
  const guess = wall - offset(tz, wall);
  return wall - offset(tz, guess);
}
/** Local YYYY-MM-DD for an instant. */
export const localDate = (tz, iso) => new Date(toWall(tz, Date.parse(iso))).toISOString().slice(0, 10);
/** The instant of a local date and HH:MM. */
export const localInstant = (tz, date, hm = '00:00') => new Date(fromWall(tz, Date.parse(`${date}T${hm}:00Z`))).toISOString();

const dayOf = (w) => Math.floor(w / DAY) * DAY;
const minuteOf = (w) => (w - dayOf(w)) / MIN;
const ceilStep = (t) => Math.ceil(t / STEP) * STEP;
const hm = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };

// ---- free time ----

// Free means clear of everything on the week, with GAP to spare on both sides, unless `gap: false`
// (a time the person picked by dragging is taken as it is).
function isFree(start, end, o) {
  const gap = o.gap === false ? 0 : GAP;
  if (o.busy.some((b) => start < b.end + gap && end > b.start - gap)) return false;
  if (o.meals === false) return true;
  const a = minuteOf(start), z = a + (end - start) / MIN;
  return !MEALS.some(([x, y]) => a < y && z > x);
}

/** Inside the day window on one local day (an asked-for evening may run to 23:30). */
const inDay = (start, length, hi = WINDOW[1]) => minuteOf(start) >= WINDOW[0] && dayOf(start + length - 1) === dayOf(start) && minuteOf(start) + length / MIN <= hi;

// The first free start from `from`. Rest is kept where it can be, not enforced: time that keeps the 15-minute
// gaps and the meals free comes first, then time without a gap, and meal time last. Without a window of the
// user's own (or with `prefer`), daytime on any day before `limit` also comes before an early or late start.
function findFree(from, length, o) {
  const tiers = [o];
  if (o.gap !== false) tiers.push({ ...o, gap: false });
  if (o.meals !== false) tiers.push({ ...o, gap: false, meals: false });
  for (const t of tiers) {
    const at = findIn(from, length, t);
    if (at !== null) return at;
  }
  return null;
}

function findIn(from, length, o) {
  if (!o.window || o.prefer) {
    const w = o.window ?? WINDOW, day = [Math.max(w[0], DAYTIME[0]), Math.min(w[1], DAYTIME[1])];
    const t = day[1] - day[0] >= length / MIN ? scan(from, length, { ...o, window: day }) : null;
    if (t !== null) return t;
  }
  return scan(from, length, o);
}

function scan(from, length, o) {
  const window = o.window ?? WINDOW, limit = o.limit ?? from + HORIZON;
  // A plan without a due date has an endless limit, so the search itself stops after a year.
  const last = Math.min(limit, from + 366 * DAY);
  for (let day = dayOf(from); day < last; day += DAY) {
    const hi = Math.min(day + window[1] * MIN, limit);
    for (let t = Math.max(day + window[0] * MIN, ceilStep(from)); t + length <= hi; t += STEP) {
      if (o.skip?.has(t)) continue;
      if (isFree(t, t + length, o)) return t;
    }
  }
  return null;
}

// ---- planning ----

function context(timeZone, now, busy) {
  const wall = (iso) => toWall(timeZone, Date.parse(iso));
  return { timeZone, now: wall(now), busy: busy.map((b) => ({ start: wall(b.start), end: wall(b.end) })), wall, iso: (w) => new Date(fromWall(timeZone, w)).toISOString() };
}
const block = (ctx, id, title, start, minutes, extra = {}) => ({ id, title, start: ctx.iso(start), end: ctx.iso(start + minutes * MIN), ...extra });

function planSlot(ctx, intent, skip = new Set(), notBefore = ctx.now) {
  const minutes = intent.minutes ?? DEFAULT_MINUTES, length = minutes * MIN, from = ceilStep(Math.max(ctx.now, notBefore));
  const notes = [];
  let start = null;
  if (intent.day || intent.after || intent.before) {
    const day = intent.day ? Date.parse(`${intent.day}T00:00:00Z`) : dayOf(ctx.now);
    const lo = intent.after ? Math.ceil(hm(intent.after) / 15) * 15 : WINDOW[0]; // on the 15-minute grid
    const hi = intent.before ? hm(intent.before) : lo >= EVENING ? AWAKE_END : Math.max(WINDOW[1], lo + minutes);
    // An evening window the user named is theirs: dinner does not block it.
    start = findFree(Math.max(from, day), length, { busy: ctx.busy, window: [lo, Math.min(hi, AWAKE_END)], limit: day + DAY, meals: lo < MEALS[2][0], skip, prefer: !intent.after && !intent.before });
    if (start === null) notes.push({ code: 'window_full' });
  }
  start ??= findFree(from, length, { busy: ctx.busy, skip });
  if (start === null) return { blocks: [], notes: [{ code: 'nothing_free' }] };
  return { blocks: [block(ctx, 'slot-1', intent.title, start, minutes)], notes };
}

// Several things on one day: each in turn, with the ones already placed kept clear (the gap applies).
function planSlots(ctx, intent) {
  const first = planSlot(ctx, intent);
  if (!intent.also || !first.blocks.length) return first;
  const blocks = [...first.blocks], notes = [...first.notes];
  for (const [i, x] of intent.also.entries()) {
    const taken = { ...ctx, busy: [...ctx.busy, ...blocks.map((b) => ({ start: ctx.wall(b.start), end: ctx.wall(b.end) }))] };
    const r = planSlot(taken, { ...intent, title: x.title, minutes: x.minutes, also: undefined });
    if (!r.blocks.length) { notes.push({ code: 'not_placed', title: x.title }); continue; }
    blocks.push({ ...r.blocks[0], id: `slot-${i + 2}` });
    for (const n of r.notes) if (!notes.some((m) => m.code === n.code)) notes.push(n);
  }
  return { blocks, notes };
}

function placeSteps(ctx, due, lengths) {
  const begin = ceilStep(ctx.now), span = due - begin;
  let best = [];
  for (const spread of [true, false]) {
    const placed = [];
    let prevEnd = begin;
    for (const [i, minutes] of lengths.entries()) {
      const length = minutes * MIN, o = { busy: ctx.busy, limit: due };
      // Spread steps over the time left so the last one is not crammed against the deadline.
      const target = spread ? begin + (span * i) / lengths.length : begin;
      const t = findFree(Math.max(target, prevEnd), length, o) ?? findFree(prevEnd, length, o);
      if (t === null) break;
      placed.push(t);
      prevEnd = t + length;
    }
    if (placed.length === lengths.length) return placed;
    if (placed.length > best.length) best = placed;
  }
  return best;
}

function planDeadline(ctx, intent) {
  const due = ctx.wall(intent.due);
  const steps = intent.steps ?? DEFAULT_STEPS.map(([name, minutes]) => ({ title: `${intent.title}: ${name}`, minutes }));
  if (due <= ctx.now) return { blocks: [], notes: [{ code: 'due_passed' }] };
  let placed = [], lengths = steps.map((s) => s.minutes);
  for (const factor of SHRINK) {
    const tryLengths = steps.map((s) => (factor === 1 ? s.minutes : Math.max(15, Math.round((s.minutes * factor) / 15) * 15)));
    const attempt = placeSteps(ctx, due, tryLengths);
    if (factor === 1 || attempt.length > placed.length) { placed = attempt; lengths = tryLengths; }
    if (attempt.length === steps.length) break;
  }
  const notes = [];
  if (placed.length < steps.length) notes.push({ code: 'steps_partial', placed: placed.length, total: steps.length });
  else if (lengths.some((m, i) => m !== steps[i].minutes)) notes.push({ code: 'steps_shortened' });
  if (intent.dueAssumed) notes.push({ code: 'due_assumed', due: intent.due });
  return { blocks: placed.map((s, i) => block(ctx, `step-${i + 1}`, steps[i].title, s, lengths[i], { step: i + 1 })), notes };
}

export function planPreview(input) {
  const req = checkRequest(input);
  const ctx = context(req.timeZone, req.now, req.busy);
  const plan = { slot: planSlots, deadline: planDeadline, move: planMove }[req.intent.kind];
  const r = plan(ctx, req.intent, req.busy);
  // A move offers all, the first two, or the item alone; each is planned with the rest left where it is.
  if (req.intent.kind === 'move' && r.blocks.length > 1) {
    const ids = r.blocks.map((b) => b.id);
    r.choices = [ids.length, ...(ids.length > 2 ? [2] : []), 1].map((n) => {
      if (n === ids.length) return { ids, blocks: r.blocks, notes: r.notes };
      const c = planMove(ctx, { ...req.intent, declined: [...req.intent.declined, ...ids.slice(n)] }, req.busy);
      return { ids: ids.slice(0, n), blocks: c.blocks, notes: c.notes };
    }).filter((c) => c.blocks.length === c.ids.length); // only answers that can be done as offered
  }
  const { day, after, before } = req.intent;
  const window = req.intent.kind === 'slot' ? Object.fromEntries(Object.entries({ day, after, before }).filter(([, v]) => v !== undefined)) : {};
  return { kind: req.intent.kind, timeZone: req.timeZone, now: req.now, ...(req.intent.kind === 'deadline' ? { due: req.intent.due } : {}), ...(Object.keys(window).length ? { window } : {}), blocks: r.blocks, notes: r.notes, ...(r.choices ? { choices: r.choices } : {}), skipped: [] };
}

// ---- move one busy item; items in its group are offered to move with it ----

// The free start nearest to `target` in one direction on one day: later (dir 1) or earlier (dir -1).
function findNear(target, length, o, dir, lo, hi) {
  for (let t = ceilStep(target); dir > 0 ? t + length <= hi : t >= lo; t += dir * STEP) {
    if (t >= lo && t + length <= hi && isFree(t, t + length, o)) return t;
  }
  return null;
}

// Parts with no room stay where they are; plan again with them fixed so nothing lands on them,
// and give up when the plan would end up out of order.
function planMove(ctx, intent, busy) {
  let declined = intent.declined, r;
  for (let i = 0; i <= busy.length; i++) {
    r = planMoveOnce(ctx, { ...intent, declined }, busy);
    if (!r.left?.length) break;
    declined = [...declined, ...r.left];
  }
  if (!r.blocks.length) return r;
  const left = declined.filter((id) => !intent.declined.includes(id));
  const at = new Map(r.blocks.map((b) => [b.id, b]));
  const item = busy.find((b) => b.id === intent.itemId);
  const parts = item.group ? busy.filter((b) => b.group === item.group && !intent.declined.includes(b.id)) : [item];
  const before = [...parts].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).map((b) => b.id);
  const after = parts.map((b) => ({ id: b.id, start: Date.parse(at.get(b.id)?.start ?? b.start) })).sort((a, b) => a.start - b.start).map((b) => b.id);
  if (before.join() !== after.join()) {
    // The rest cannot follow in order: offer the item alone and say the rest stays where it is.
    const rest = parts.filter((b) => b.id !== item.id).map((b) => b.id);
    const alone = planMoveOnce(ctx, { ...intent, declined: [...intent.declined, ...rest] }, busy);
    return alone.blocks.length ? { blocks: alone.blocks, notes: [{ code: 'not_all_fit', left: rest }] } : { blocks: [], notes: [{ code: 'no_room_for_change' }] };
  }
  return { blocks: r.blocks, notes: left.length ? [{ code: 'not_all_fit', left }] : [] };
}

function planMoveOnce(ctx, intent, busy) {
  const item = busy.find((b) => b.id === intent.itemId);
  if (!item) fail('intent.itemId is not one of the busy items');
  const start = ctx.wall(item.start), length = ctx.wall(item.end) - start;
  const day = intent.day ? Date.parse(`${intent.day}T00:00:00Z`) : dayOf(start);
  const plan = (item.group ? busy.filter((b) => b.group === item.group && (b.id === item.id || !intent.declined.includes(b.id))) : [item])
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const moving = new Set(plan.map((b) => b.id));
  const taken = busy.filter((b) => !moving.has(b.id)).map((b) => ({ start: ctx.wall(b.start), end: ctx.wall(b.end) }));
  const lo = Math.max(day + WINDOW[0] * MIN, ceilStep(ctx.now)), hi = day + AWAKE_END * MIN;
  if (intent.to && day + hm(intent.to) * MIN < ctx.now) return { blocks: [], notes: [{ code: 'time_passed' }] };
  const target = intent.to ? day + hm(intent.to) * MIN : intent.by !== undefined ? start + intent.by * MIN : day + minuteOf(start) * MIN;
  const dir = target < start ? -1 : 1;
  // "An hour earlier" never ends up later; a named time may take the nearest free time on either side.
  const near = (d) => findNear(Math.max(target, lo), length, { busy: taken, meals: false }, d, lo, hi);
  // A time the person named is theirs when nothing sits there: right against another event is marked, not refused.
  const exact = intent.to && target >= lo && target + length <= hi && isFree(target, target + length, { busy: taken, meals: false, gap: false }) ? target : null;
  const s = exact ?? near(dir) ?? (intent.by === undefined ? near(-dir) : null);
  if (s === null || s === start) return { blocks: [], notes: [{ code: 'no_room_for_change' }] };
  const moved = (b, t, len, extra = {}) => ({ id: b.id, title: b.title || 'Busy', start: ctx.iso(t), end: ctx.iso(t + len), from: { start: b.start, end: b.end }, moved: true, ...extra });
  taken.push({ start: s, end: s + length });
  const placed = new Map([[item.id, moved(item, s, length)]]);
  const left = [];
  // The rest of the plan keeps its order around the item: earlier parts stay before it, later parts after it.
  const k = plan.findIndex((b) => b.id === item.id), delta = s - start;
  const place = (g, from, dir2, bound) => {
    const gs = ctx.wall(g.start), glen = ctx.wall(g.end) - gs;
    const t = dir2 > 0 ? findNear(Math.max(gs + delta, from, lo), glen, { busy: taken, meals: false }, 1, lo, hi)
      : (() => { const at = Math.max(lo, Math.min(gs + delta, bound - glen)); return findNear(at, glen, { busy: taken, meals: false }, -1, lo, bound) ?? findNear(at, glen, { busy: taken, meals: false }, 1, lo, bound); })();
    if (t === null) return null;
    taken.push({ start: t, end: t + glen });
    placed.set(g.id, moved(g, t, glen, { together: true }));
    return t;
  };
  // Once one part has no room, the parts beyond it stay too, so the order never breaks.
  let edge = s + length, stuck = false;
  for (const g of plan.slice(k + 1)) {
    const t = stuck ? null : place(g, edge, 1);
    if (t === null) { stuck = true; if (!left.includes(g.id)) left.push(g.id); } else edge = ctx.wall(placed.get(g.id).end);
  }
  edge = s; stuck = false;
  for (const g of plan.slice(0, k).reverse()) {
    const t = stuck ? null : place(g, 0, -1, edge);
    if (t === null) { stuck = true; if (!left.includes(g.id)) left.push(g.id); } else edge = t;
  }
  const blocks = plan.filter((b) => placed.has(b.id)).map((b) => placed.get(b.id));
  // The item first, then the rest in time order.
  blocks.sort((a, b) => (a.id === item.id ? -1 : b.id === item.id ? 1 : Date.parse(a.start) - Date.parse(b.start)));
  return { blocks, notes: [], left };
}

// ---- re-planning ----

// Keep ids[0] where it is and re-place the rest after it. A later step stays
// put unless order or a clash forces it to move; moved steps are marked.
function cascade(ctx, blocks, ids, limit) {
  const by = new Map(blocks.map((b) => [b.id, { ...b }]));
  let prevEnd = ctx.wall(by.get(ids[0]).end), unplaced = 0;
  const pending = new Set(ids.slice(1));
  for (const id of ids.slice(1)) {
    pending.delete(id);
    const b = by.get(id), s = ctx.wall(b.start), length = ctx.wall(b.end) - s;
    const busy = [...ctx.busy, ...[...by.values()].filter((x) => x.id !== id && !pending.has(x.id)).map((x) => ({ start: ctx.wall(x.start), end: ctx.wall(x.end) }))];
    if (!(s >= prevEnd && s + length <= limit && inDay(s, length) && isFree(s, s + length, { busy, meals: false }))) {
      const t = findFree(prevEnd, length, { busy, limit });
      if (t === null) { by.delete(id); unplaced += 1; continue; }
      Object.assign(b, { start: ctx.iso(t), end: ctx.iso(t + length), moved: true });
    }
    prevEnd = ctx.wall(b.end);
  }
  return { blocks: blocks.filter((b) => by.has(b.id)).map((b) => by.get(b.id)), unplaced };
}

export function replanPreview(input) {
  const proposal = checkProposal(input?.proposal), change = checkChange(input?.change), busy = checkBusy(input?.busy);
  const ctx = context(proposal.timeZone, proposal.now, busy);
  const blocks = proposal.blocks;
  const out = (b, notes = [], extra = {}) => ({ ...proposal, ...extra, blocks: b, notes });

  if (change.type === 'another') {
    const cur = blocks[0];
    if (proposal.kind !== 'slot' || !cur || blocks.length > 1) return out(blocks);
    const skipped = [...proposal.skipped, cur.start];
    const skip = new Set(skipped.map(ctx.wall));
    const minutes = (Date.parse(cur.end) - Date.parse(cur.start)) / MIN;
    // A real alternative: inside the window that was asked for, starting after the offered slot ends.
    const r = planSlot(ctx, { title: cur.title, minutes, ...proposal.window }, skip, ctx.wall(cur.end));
    // The window was asked for: when it has no other free time, keep the offer and say so.
    if (proposal.window && r.notes.some((n) => n.code === 'window_full')) return out(blocks, [{ code: 'no_other_time' }]);
    return r.blocks.length ? out([{ ...r.blocks[0], id: cur.id }], r.notes, { skipped }) : out(blocks, [{ code: 'nothing_free' }]);
  }

  // Several things of one sentence are not in an order: moving one leaves the others where they are.
  if (change.type === 'move' && proposal.kind === 'slot') {
    const t = blocks.find((b) => b.id === change.blockId);
    if (!t) return out(blocks);
    const s = ctx.wall(new Date(Date.parse(change.start)).toISOString()), length = ctx.wall(t.end) - ctx.wall(t.start);
    const others = blocks.filter((b) => b.id !== t.id).map((b) => ({ start: ctx.wall(b.start), end: ctx.wall(b.end) }));
    if (!(s % STEP === 0 && s >= ctx.now && inDay(s, length) && isFree(s, s + length, { busy: others, meals: false, gap: false }))) return out(blocks, [{ code: 'move_not_free' }]);
    return out(blocks.map((b) => (b.id === t.id ? { ...b, start: ctx.iso(s), end: ctx.iso(s + length) } : b)));
  }

  const order = [...blocks].sort((a, b) => (a.step ?? 0) - (b.step ?? 0));
  const i = order.findIndex((b) => b.id === change.blockId);
  if (i < 0) return out(blocks);
  const limit = proposal.due ? ctx.wall(proposal.due) : Infinity;
  const target = order[i], length = Date.parse(target.end) - Date.parse(target.start), ids = order.slice(i).map((b) => b.id);
  const finish = (r) => out(r.blocks, r.unplaced ? [{ code: 'no_room_for_change' }] : []);

  if (change.type === 'move') {
    // A time the person drags to is theirs: it may sit over something on the week (the card says so). It must
    // still be inside the day, after the previous step, clear of the plan's other steps and before the due time.
    const s = ctx.wall(new Date(Date.parse(change.start)).toISOString()), prev = i ? ctx.wall(order[i - 1].end) : ctx.now;
    const others = blocks.filter((b) => !ids.includes(b.id)).map((b) => ({ start: ctx.wall(b.start), end: ctx.wall(b.end) }));
    if (!(s % STEP === 0 && s >= prev && s + length <= limit && inDay(s, length) && isFree(s, s + length, { busy: others, meals: false, gap: false }))) return out(blocks, [{ code: 'move_not_free' }]);
    return finish(cascade(ctx, blocks.map((b) => (b.id === target.id ? { ...b, start: ctx.iso(s), end: ctx.iso(s + length) } : b)), ids, limit));
  }
  // more-time
  const grown = length + change.minutes * MIN;
  const fixed = blocks.filter((b) => !ids.includes(b.id)).map((b) => ({ start: ctx.wall(b.start), end: ctx.wall(b.end) }));
  const o = { busy: [...ctx.busy, ...fixed], limit };
  let s = ctx.wall(target.start);
  const hi = proposal.window?.after && hm(proposal.window.after) >= EVENING ? AWAKE_END : WINDOW[1];
  if (!(s + grown <= limit && inDay(s, grown, hi) && isFree(s, s + grown, o))) {
    if (proposal.kind === 'slot' && proposal.window) {
      // A slot that was asked for a window grows only inside that window.
      const r = planSlot(ctx, { title: target.title, minutes: grown / MIN, ...proposal.window });
      if (!r.blocks.length || r.notes.length) return out(blocks, [{ code: 'no_room_for_change' }]);
      return out([{ ...r.blocks[0], id: target.id, moved: true }]);
    }
    const t = findFree(i ? ctx.wall(order[i - 1].end) : ceilStep(ctx.now), grown, o);
    if (t === null) return out(blocks, [{ code: 'no_room_for_change' }]);
    s = t;
  }
  const movedSelf = ctx.iso(s) !== target.start;
  return finish(cascade(ctx, blocks.map((b) => (b.id === target.id ? { ...b, start: ctx.iso(s), end: ctx.iso(s + grown), ...(movedSelf ? { moved: true } : {}) } : b)), ids, limit));
}
