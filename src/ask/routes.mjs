// The Ask routes as plain functions, with no Node APIs, so the same code answers
// on the server (src/ask/api.mjs) and in the browser (the live demo on GitHub Pages).
//   /api/ask           one sentence → reply text + plan preview (or a follow-up change to the open plan)
//   /api/ask/replan    another time, move a step, more time for a step
//   /api/ask/week      the sample week the page starts from
//   /api/plan-preview  for a host app whose own agent already understood the sentence: intent → plan
// Nothing here writes to any calendar. Adding is the caller's job, after the user taps Add.
import { checkProposal, isTimeZone, localDate, localInstant, planPreview, PlanInputError, replanPreview } from './engine.mjs';
import { readAsk } from './reader.mjs';

export const ROUTES = ['/api/ask', '/api/ask/replan', '/api/ask/week', '/api/plan-preview'];

/** A believable sample week on the user's own clock, starting today. */
export function sampleBusy(timeZone, now) {
  const day = (n) => localDate(timeZone, new Date(Date.parse(now) + n * 86_400_000).toISOString());
  let n = 0;
  const ev = (d, a, b, title, group) => ({ id: `sample-${++n}`, start: localInstant(timeZone, day(d), a), end: localInstant(timeZone, day(d), b), title, ...(group ? { group } : {}) });
  return [
    ev(0, '10:00', '12:00', 'Lecture'), ev(0, '14:00', '17:30', 'Work'), ev(0, '20:00', '21:00', 'Call with Mia'),
    ev(1, '09:00', '18:00', 'Work'),
    ev(2, '09:00', '12:00', 'Work'), ev(2, '15:00', '18:00', 'Work'),
    ev(3, '09:00', '18:00', 'Work'),
    ev(4, '09:00', '13:00', 'Work'),
    // One plan in three parts: moving the shopping raises the cooking and the lunch. The post office is unrelated.
    ev(5, '09:30', '10:30', 'Shopping', 'lunch'), ev(5, '11:00', '12:00', 'Cooking', 'lunch'), ev(5, '12:00', '13:30', 'Lunch with Sam', 'lunch'),
    ev(5, '16:00', '16:30', 'Post office'),
  ];
}

// Replies are as short as they can be: the card and the week carry the detail.
const NONE = "Can't plan that";
function replyText(proposal) {
  const n = proposal.blocks.length;
  if (proposal.kind === 'move') {
    if (!n) return proposal.notes.some((x) => x.code === 'time_passed') ? 'Already passed' : 'No free time';
    return n > 1 ? 'Move together?' : `${proposal.blocks[0].title} moves`;
  }
  if (!n) return proposal.notes.some((x) => x.code === 'due_passed') ? 'Already passed' : 'No free time';
  if (proposal.kind === 'slot' && n > 1) return `${n} fit`;
  if (proposal.kind === 'slot') return `${Math.round((Date.parse(proposal.blocks[0].end) - Date.parse(proposal.blocks[0].start)) / 60000)} min free`;
  return `${n} ${n === 1 ? 'session' : 'sessions'}`;
}

export async function askRoute(body, { env = globalThis.process?.env ?? {}, fetch = globalThis.fetch, clock = () => new Date(), replies = {} } = {}) {
  const text = String(body?.text ?? '').trim().slice(0, 2000);
  if (!text) return { status: 400, body: { error: 'text is required' } };
  const timeZone = isTimeZone(body.timeZone) ? body.timeZone : 'UTC';
  const now = typeof body.now === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(body.now) && Number.isFinite(Date.parse(body.now)) ? new Date(Date.parse(body.now)).toISOString() : clock().toISOString();
  const busy = Array.isArray(body.busy) ? body.busy : sampleBusy(timeZone, now);
  const declined = Array.isArray(body.declined) ? body.declined : [];
  let open = null;
  if (body.proposal) try { open = checkProposal(body.proposal); } catch { open = null; }
  const read = await readAsk(text, { timeZone, now, openDeadline: open?.kind === 'deadline' && open.blocks.length > 0, busy, env, fetch, replies });
  const meta = { source: read.source, ...(read.fallback && { fallback: read.fallback }), busy, timeZone, now };
  if (read.type === 'more-time') {
    const step = open.blocks.find((b) => b.step === read.step) ?? open.blocks[0];
    const proposal = replanPreview({ proposal: open, change: { type: 'more-time', blockId: step.id, minutes: read.minutes }, busy });
    const stuck = proposal.notes.some((n) => n.code === 'no_room_for_change');
    const reply = stuck ? 'No room' : `+${read.minutes} min`;
    return { status: 200, body: { reply, proposal, followUp: true, ...meta } };
  }
  if (read.type === 'due') {
    const titleOf = open.blocks[0]?.title.split(':')[0] || 'It';
    const proposal = planPreview({ intent: { kind: 'deadline', title: titleOf, due: read.due }, now, timeZone, busy });
    return { status: 200, body: { reply: replyText(proposal), proposal, followUp: true, ...meta } };
  }
  if (read.type === 'ask-due') return { status: 200, body: { reply: 'Due when?', proposal: null, ...meta } };
  if (read.type === 'move') {
    const intent = { kind: 'move', itemId: read.itemId, to: read.to, by: read.by, day: read.day, declined };
    const proposal = planPreview({ intent, now, timeZone, busy });
    return { status: 200, body: { reply: replyText(proposal), proposal, ...meta } };
  }
  if (read.type === 'none') return { status: 200, body: { reply: NONE, proposal: null, ...meta } };
  const proposal = planPreview({ intent: read.intent, now, timeZone, busy });
  return { status: 200, body: { reply: replyText(proposal), proposal, ...meta } };
}

/** The sample week on the user's clock, for the page to start from. */
export function weekRoute(body, clock = () => new Date()) {
  const timeZone = isTimeZone(body?.timeZone) ? body.timeZone : 'UTC';
  return { busy: sampleBusy(timeZone, clock().toISOString()) };
}

/** Answers one route with { status, body }; `opts` go to askRoute (env, fetch, clock, replies). */
export async function route(url, body, opts = {}) {
  try {
    if (url === '/api/ask') return await askRoute(body, opts);
    if (url === '/api/ask/week') return { status: 200, body: weekRoute(body, opts.clock) };
    if (url === '/api/ask/replan') return { status: 200, body: { proposal: replanPreview({ ...body, busy: body?.busy ?? [] }) } };
    return { status: 200, body: planPreview(body) };
  } catch (err) {
    // Never echo the input back: busy titles can be private.
    return { status: 400, body: { error: err instanceof PlanInputError ? err.message : 'bad request' } };
  }
}
