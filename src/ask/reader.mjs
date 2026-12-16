// Turns one sentence typed in Ask into an engine intent on the user's local
// clock. The model (or the recorded replies, or the rules parser) only reads
// the text; the engine plans. A host app whose own agent already understands
// the sentence skips this file and calls the engine with an intent directly.
import { readIntent, STEP_NAMES } from '../planner/approaches/hybrid-live.mjs';
import { parseDeadline, parseMinutes } from '../planner/core.mjs';
import { fromWall, localDate, toWall } from './engine.mjs';

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const clean = (s) => cap(String(s || '').trim().replace(/^(the|my|a|an)\s+/i, '')).slice(0, 120);
const DEADLINE_WORDS = /\b(due|deadline|submit|hand in|hand it in|no later than|prior to|ahead of|need it by|must be (?:done|finished)|needs? .* back by|by the \d)/i;

/** Due instant from a wording such as "Thursday at 3 pm" or "the 20th", read on the local clock. */
export function localDeadline(text, timeZone, now) {
  const wallNow = toWall(timeZone, Date.parse(now));
  const dl = parseDeadline(String(text || ''), wallNow);
  return dl ? { due: new Date(fromWall(timeZone, dl.ms)).toISOString(), assumed: dl.assumed } : null;
}

function slotIntent(reply, request, timeZone, now) {
  const today = localDate(timeZone, now);
  // Calendar arithmetic on the local date, so a DST day still has a "tomorrow".
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const minutes = Math.min(480, Math.max(5, Math.round(Number(reply.minutes) || parseMinutes(request) || 30)));
  // Without a model the reply has no hour: "after 7 pm" and "tomorrow evening" are read from the sentence.
  // A clock time needs am/pm or "tonight" right after it ("after 7:30 pm", "after 8 tonight"); a bare number
  // ("after 2 days", "after 9") is not guessed.
  const said = String(request || '').match(/\bafter\s+(\d{1,2})(?::(\d\d))?\s*(am|pm|tonight|this evening|in the evening)\b/i);
  const saidAt = said && Number(said[1]) >= 1 && Number(said[1]) <= 12 && Number(said[2] ?? 0) < 60
    ? `${String((Number(said[1]) % 12) + (said[3].toLowerCase() === 'am' ? 0 : 12)).padStart(2, '0')}:${said[2] ?? '00'}` : null;
  const hour = Number(reply.afterHour) || (saidAt ? Number(saidAt.slice(0, 2)) : /\bevening\b/i.test(request) ? 18 : 0);
  const intent = { kind: 'slot', title: clean(reply.title) || 'Focus time', minutes };
  if (reply.when === 'tomorrow' || (!reply.when && /\btomorrow\b/i.test(request))) intent.day = tomorrow;
  else if (reply.when === 'today' || reply.when === 'tonight' || hour) intent.day = today;
  if (saidAt && Number(saidAt.slice(0, 2)) === hour) intent.after = saidAt; // keeps the minutes the model drops
  else if (hour >= 1 && hour < 24) intent.after = `${String(Math.floor(hour)).padStart(2, '0')}:00`;
  else if (reply.when === 'tonight') intent.after = '18:00';
  return intent;
}

// "An hour to write the plan and half an hour to read tomorrow": several things, each with its own length.
export function splitThings(request) {
  const parts = String(request || '').split(/\s*(?:,\s*and|,|\band\b|;)\s*/i);
  const things = [];
  for (const part of parts) {
    const minutes = parseMinutes(part);
    const what = part.match(/\b(?:to|for)\s+(?:a |an |the |my )?([a-z][a-z' ]{1,40}?)\s*(?:\b(?:tomorrow|today|tonight|after|before|on|in the)\b.*)?$/i)?.[1];
    if (minutes && what) things.push({ title: cap(what.trim()), minutes: Math.min(480, Math.max(5, Math.round(minutes))) });
  }
  return things.length > 1 ? things.slice(0, 5) : null;
}

const OWN_STEPS = ['first pass', 'main work', 'final check'];

// ---- "push my grocery run to the afternoon": which calendar item, and where to ----

const SAME = { grocery: 'shop', groceries: 'shop', shopping: 'shop', shops: 'shop', cooking: 'cook', meeting: 'meet', meetings: 'meet' };
const IGNORE = new Set(['the', 'my', 'a', 'an', 'to', 'with', 'and', 'of', 'for', 'run', 'it', 'that', 'this', 'on', 'at', 'in', 'i', 'can', 'cant', 'push', 'move', 'shift', 'later', 'earlier', 'time', 'today', 'tomorrow', 'call', 'work']);
const words = (t) => String(t || '').toLowerCase().replace(/[’']s\b/g, '').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w && !IGNORE.has(w)).map((w) => SAME[w] ?? w.replace(/(?:ping|ing|es|s)$/, ''));
const PARTS = { morning: '09:00', afternoon: '14:00', evening: '18:00', tonight: '19:00', night: '19:00' };

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** "to tomorrow" (from today), "to the next day" (from the item's day), "to Sunday" (the next Sunday from today). */
function moveDay(t, item, timeZone, now) {
  const today = localDate(timeZone, now);
  if (/\btomorrow\b/.test(t)) return { day: addDays(today, 1) };
  if (/\b(next day|day after)\b/.test(t)) return { day: addDays(localDate(timeZone, item.start), 1) };
  const w = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(t));
  if (w < 0) return {};
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  return { day: addDays(today, ((w - dow + 7) % 7) || 7) };
}

/** The busy item a sentence asks to move and where to, or null. */
export function readMove(request, busy, { timeZone, now }) {
  const t = String(request || '').toLowerCase();
  // Only a sentence that asks to move a named item: the item comes right after the verb
  // ("push my grocery run …"), so "bring snacks to the lecture" and "find me 20 minutes … later" are not moves.
  if (/\b(find|need|due|deadline|minutes to|time to|time for|remind|should i)\b/.test(t)) return null;
  const tokens = t.replace(/[^a-z'\s]/g, ' ').split(/\s+/).filter(Boolean);
  const named = [];
  tokens.forEach((w, i) => {
    if (!/^(push|move|shift|reschedule|postpone)$/.test(w) && !(w === 'bring' && tokens[i + 2] === 'forward')) return;
    for (const x of tokens.slice(i + 1, i + 5)) { if (/^(to|at|until|till|by|before|after)$/.test(x)) break; named.push(...words(x)); }
  });
  if (!named.length) return null;
  const said = new Set(named);
  const upcoming = (busy || []).filter((b) => b.id && Date.parse(b.end) > Date.parse(now)).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const item = upcoming.find((b) => words(b.title).some((w) => w.length > 2 && said.has(w)));
  if (!item) return null;
  const clock = t.match(/\b(?:to|at|until|till)\s+(\d{1,2})(?::(\d\d))?\s*(am|pm)?\b/);
  const part = Object.keys(PARTS).find((k) => new RegExp(`\\b${k}\\b`).test(t));
  if (clock) {
    let h = Number(clock[1]) % 24;
    if (clock[3] === 'pm' && h < 12) h += 12;
    if (clock[3] === 'am' && h === 12) h = 0;
    if (!clock[3] && h >= 1 && h <= 7) h += 12; // "to 3" means 3 pm
    return { itemId: item.id, title: item.title, to: `${String(h).padStart(2, '0')}:${clock[2] ?? '00'}`, ...moveDay(t, item, timeZone, now) };
  }
  const day = moveDay(t, item, timeZone, now);
  if (part) return { itemId: item.id, title: item.title, to: PARTS[part], ...day };
  if (day.day) return { itemId: item.id, title: item.title, ...day };
  const minutes = parseMinutes(t) || 60;
  return { itemId: item.id, title: item.title, by: /\b(earlier|forward)\b/.test(t) ? -minutes : minutes };
}

/**
 * Reads `request` and returns one of:
 * { type: 'plan', intent } | { type: 'more-time', step, minutes } | { type: 'due', due }
 * | { type: 'ask-due', title } | { type: 'move', itemId, title, to | by }
 * | { type: 'none' }, plus `source` and `fallback`.
 */
export async function readAsk(request, { timeZone, now, openDeadline = false, busy = [], env, fetch, replies }) {
  const wallNow = toWall(timeZone, Date.parse(now));
  const move = readMove(request, busy, { timeZone, now });
  if (move) return { type: 'move', ...move, source: 'rules' };
  // "The main work needs an hour more": the card's own step names, read without a model.
  const own = openDeadline ? OWN_STEPS.findIndex((n) => request.toLowerCase().includes(n)) : -1;
  // No number ("more time for the main work") means 30 minutes, the same as the card's +30 min.
  const ownMinutes = own >= 0 && /\b(more|longer|extra)\b/i.test(request) ? parseMinutes(request.replace(/\b(more|extra)\s+(?=(?:minutes?|mins?|hours?|hrs?)\b)/gi, '')) || 30 : null;
  if (ownMinutes) return { type: 'more-time', step: own + 1, minutes: Math.max(5, Math.min(240, ownMinutes)), source: 'rules' };
  const { reply, source, fallback } = await readIntent(request, { hasPlan: openDeadline, nowMs: wallNow, env, fetch, replies });
  const meta = { source, ...(fallback && { fallback }) };
  if (openDeadline && reply.kind === 'more-time') {
    const step = Math.max(0, STEP_NAMES.indexOf(String(reply.target).toLowerCase()));
    return { type: 'more-time', step: step + 1, minutes: Math.max(5, Math.min(240, Math.round(Number(reply.minutes) || 60))), ...meta };
  }
  if (openDeadline && reply.kind === 'set-deadline') {
    const dl = localDeadline(reply.deadlineText || request, timeZone, now);
    return dl ? { type: 'due', due: dl.due, ...meta } : { type: 'ask-due', title: '', ...meta };
  }
  const deadlineLike = reply.kind === 'deadline' || (reply.kind === 'basic' && DEADLINE_WORDS.test(request) && localDeadline(request, timeZone, now));
  if (deadlineLike) {
    const title = clean(reply.what || reply.title) || 'Your deadline';
    const dl = localDeadline(reply.deadlineText, timeZone, now) ?? localDeadline(request, timeZone, now);
    if (!dl) return { type: 'ask-due', title, ...meta };
    return { type: 'plan', intent: { kind: 'deadline', title, due: dl.due, dueAssumed: dl.assumed }, ...meta };
  }
  if (reply.kind === 'basic') {
    const intent = slotIntent(reply, request, timeZone, now), things = splitThings(request);
    if (things) Object.assign(intent, { title: things[0].title, minutes: things[0].minutes, also: things.slice(1) });
    return { type: 'plan', intent, ...meta };
  }
  return { type: 'none', ...meta };
}
