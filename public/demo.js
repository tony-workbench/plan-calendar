// Visual demo: the page keeps the fake calendar and the open plan; the planning API does the thinking.
// The planner works on a wall clock stored as UTC ISO strings (17:00Z = 5 PM on the user's own clock),
// so the page reads the UTC fields and shows them as the viewer's local time, labelled with the viewer's zone.
const HOUR = 48, FIRST = 7, LAST = 23, MIN = 60000, DAY = 86400000, WEEK = 7 * DAY, COMPACT = 40;
const $ = (id) => document.getElementById(id);
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ZONE = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? '';
// Inline stroke icons for the block tags, so a block's state is never shown by colour alone.
const ICONS = {
  Locked: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  New: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  Moved: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
};
let base, events = [], plan = null, weekStart, hidden = true, dismissed = false, selected = null, history = [], flash = '';

const NO_ANSWER = 'The planner did not answer. Try again.';
async function call(url, init) {
  const res = await fetch(url, init), out = await res.json();
  if (!res.ok) throw new Error(out.error ?? `status ${res.status}`);
  return out;
}
const post = (url, body) => call(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
// A failed request leaves the plan as it was before and says so.
const failed = () => { undo(); setNotes(NO_ANSWER); };
const snap = () => history.push(JSON.parse(JSON.stringify({ events, plan, hidden, flash: '' })));
const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const parts = (v) => { const d = new Date(v); return { h: d.getUTCHours(), m: d.getUTCMinutes() }; };
const clock = (h, m, ampm = true) => `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${!ampm ? '' : h < 12 ? ' AM' : ' PM'}`;
// "9 – 10 AM", "11 AM – 1 PM", "9:30 – 10:15 AM"
const range = (a, b) => { const s = parts(a), e = parts(b), same = (s.h < 12) === (e.h < 12); return `${clock(s.h, s.m, !same)} – ${clock(e.h, e.m)}`; };
const dayName = (v) => { const d = new Date(v); return `${DAYS[(d.getUTCDay() + 6) % 7]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const weekOf = (v) => weekStart + Math.floor((Date.parse(v) - weekStart) / WEEK) * WEEK;
function weekLabel(ws) {
  const a = new Date(ws), b = new Date(ws + 6 * DAY);
  const end = a.getUTCMonth() === b.getUTCMonth() ? b.getUTCDate() : `${MONTHS[b.getUTCMonth()]} ${b.getUTCDate()}`;
  return `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()} – ${end}, ${b.getUTCFullYear()}`;
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// Proposed blocks outside the shown week: how many, and the nearest such week (later weeks first) to jump to.
function elsewhere() {
  const weeks = planBlocks().filter((b) => !(isCand(b) && hidden)).map((b) => weekOf(b.start)).filter((w) => w !== weekStart);
  if (!weeks.length) return null;
  const later = weeks.filter((w) => w > weekStart), target = later.length ? Math.min(...later) : Math.max(...weeks);
  const t = new Date(target), where = target === weekStart + WEEK ? 'next week' : target === weekStart - WEEK ? 'last week' : `in the week of ${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}`;
  const there = weeks.filter((w) => w === target).length;
  return { there, target, where, later: target > weekStart, summary: there === weeks.length ? `${there} ${where}` : `${weeks.length} in other weeks` };
}

const isCand = (b) => b.kind === 'candidate';
const planBlocks = () => plan?.blocks ?? [];

function setNotes(text) { $('notes').textContent = text; }

function drawAxis() {
  const cal = $('calendar');
  cal.innerHTML = `<div class="corner" title="Times are shown in your time zone">${esc(ZONE)}</div><div class="heads"></div><div id="axis"></div><div id="grid"></div>`;
  const heads = cal.querySelector('.heads'), axis = $('axis'), grid = $('grid');
  const h = (LAST - FIRST) * HOUR;
  axis.style.height = grid.style.height = `${h}px`;
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart + i * DAY);
    heads.insertAdjacentHTML('beforeend', `<div><small>${DAYS[i]}</small><b>${d.getUTCDate()}</b></div>`);
    const col = document.createElement('div'); col.className = 'daycol'; col.style.left = `${(i / 7) * 100}%`; col.style.width = `${100 / 7}%`; grid.append(col);
  }
  for (let hr = FIRST; hr <= LAST; hr++) axis.insertAdjacentHTML('beforeend', `<span style="top:${(hr - FIRST) * HOUR}px">${clock(hr % 24, 0)}</span>`);
  return grid;
}

function place(grid, b, cls, label, extra = {}) {
  const s = Date.parse(b.start), e = Date.parse(b.end), day = Math.floor((s - weekStart) / DAY);
  if (day < 0 || day > 6) return false;
  const top = ((s - weekStart - day * DAY) / 3600000 - FIRST) * HOUR, height = Math.max(18, ((e - s) / 3600000) * HOUR - 2);
  if (top + height < 0 || top > (LAST - FIRST) * HOUR) return false;
  const el = document.createElement('div');
  el.className = `blk ${cls}${height < COMPACT ? ' compact' : ''}`; el.dataset.id = b.id; el.dataset.start = b.start;
  el.style.cssText = `top:${top}px;height:${height}px;left:calc(${day} * 100% / 7 + 3px);width:calc(100% / 7 - 6px)`;
  const time = range(b.start, b.end);
  el.title = `${b.title} · ${time}${label === 'Locked' ? ' · locked' : ''}`;
  const start = clock(parts(b.start).h, parts(b.start).m);
  const tag = label ? `<span class="tag">${ICONS[label] ?? ''}<span class="tx">${label}</span></span>` : '';
  const lines = Math.max(1, Math.floor((height - 24) / 16));
  el.innerHTML = `<span class="tm">${tag}<span class="full">${time}</span><span class="short">${start}</span></span><span class="ti" style="-webkit-line-clamp:${lines}">${esc(b.title)}</span>`;
  Object.assign(el.dataset, extra);
  grid.append(el);
  return el;
}

function draw() {
  const grid = drawAxis();
  $('week-label').textContent = weekLabel(weekStart);
  for (const e of events) place(grid, e, 'event', 'Locked');
  for (const b of planBlocks()) {
    if (isCand(b) && hidden) continue;
    const el = place(grid, b, isCand(b) ? 'candidate' : b.moved ? 'proposed moved' : 'proposed', isCand(b) ? '?' : b.moved ? 'Moved' : 'New');
    if (el && !isCand(b)) el.dataset.drag = '1';
  }
  const off = elsewhere(), link = $('other-weeks');
  link.hidden = !off;
  if (off) {
    const text = `${off.there} more ${off.there === 1 ? 'block' : 'blocks'} ${off.where}`;
    link.textContent = off.later ? `${text} →` : `← ${text}`;
    link.onclick = () => { weekStart = off.target; draw(); };
  }
  $('undo').disabled = !history.length;
  drawPrompt();
}

function button(text, onClick, primary) {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = text; if (primary) b.className = 'primary'; b.onclick = onClick; return b;
}

function drawPrompt() {
  const box = $('prompt'); box.replaceChildren();
  const detail = $('detail'); detail.hidden = true;
  if (flash) { box.append(Object.assign(document.createElement('strong'), { textContent: flash })); return; }
  const q = plan?.question, cands = planBlocks().filter(isCand), real = planBlocks().filter((b) => !isCand(b));
  if (selected && cands.some((c) => c.id === selected)) {
    const c = cands.find((x) => x.id === selected);
    detail.hidden = false;
    detail.innerHTML = `<strong>${esc(c.title.replace(/\?$/, ''))}</strong><dl><dt>When</dt><dd>${dayName(c.start)}, ${range(c.start, c.end)}</dd><dt>Place</dt><dd>${esc(c.place)}</dd><dt>Reason</dt><dd>${esc(c.reason)}</dd><dt>Source</dt><dd>${esc(c.source)}</dd></dl><p>Adding it to the calendar does not register, ticket or book anything.</p>`;
    detail.append(button('Add this one', () => confirmCandidate(c), true), ' ', button('Close', () => { selected = null; drawPrompt(); }));
    return;
  }
  if (cands.length && q && hidden) {
    box.append(q.text + ' ', button('Show me', () => { hidden = false; draw(); }, true), button('Not now', () => { dismissed = true; plan = null; hidden = true; setNotes('Okay, I will not bring these up again.'); draw(); }));
  } else if (cands.length) {
    box.append('Click a question-mark block to see place, reason and source.');
  } else if (q && real.length) {
    const ids = q.items, cook = real.find((b) => /cooking/i.test(b.title) && ids.includes(b.id));
    box.append(q.text + ' ', button('All', () => answer('all'), true));
    if (cook) box.append(button('Only cooking', () => answer([cook.id])));
    box.append(button('No', () => answer([])));
  } else if (real.length) {
    const off = elsewhere(), count = Object.assign(document.createElement('span'), { className: 'count', textContent: `${plural(real.length, 'proposed block')}${off ? ` (${off.summary})` : ''}` });
    box.append(count, button(real.length > 1 ? `Add all ${real.length}` : 'Add it', addIt, true), button('Not now', () => { snap(); plan = null; setNotes(''); draw(); }));
  }
}

function addIt() {
  snap();
  for (const b of planBlocks().filter((x) => !isCand(x))) events.push({ id: b.id, title: b.title, start: b.start, end: b.end });
  plan = null; flash = 'Saved to the fake calendar';
  setNotes('Nothing was sent to Google Calendar. You can undo.'); draw();
  setTimeout(() => { flash = ''; drawPrompt(); }, 4000);
}

function confirmCandidate(c) {
  snap();
  events.push({ id: c.id, title: c.title.replace(/\?$/, ''), start: c.start, end: c.end });
  plan = null; selected = null; hidden = true; flash = 'Saved to the fake calendar';
  setNotes('Only the chosen activity was added. Nothing was registered, bought or booked.'); draw();
  setTimeout(() => { flash = ''; drawPrompt(); }, 4000);
}

function receive(next, fallback) {
  plan = next.blocks.length || next.question ? next : null;
  flash = ''; selected = null;
  hidden = planBlocks().some(isCand) && Boolean(next.question);
  setNotes([next.question && !next.blocks.length ? next.question.text : '', ...(next.notes ?? []), fallback].filter(Boolean).join(' '));
  if (plan && !plan.blocks.length) plan = null;
  draw();
}

async function answer(confirm) {
  let out;
  try { out = await post('/api/replan', { plan, events, answers: { confirm } }); } catch { setNotes(NO_ANSWER); return; }
  const moved = out.plan.blocks.filter((b) => b.moved).map((b) => b.title);
  plan = out.plan; setNotes(moved.length ? `Moved: ${moved.join(', ')}.` : (out.plan.notes ?? []).join(' ')); draw();
}

async function ask(text) {
  if (!text.trim()) return;
  const keep = plan?.meta?.kind === 'deadline' ? plan : null;
  snap();
  let out;
  try { out = await post('/api/plan', { request: text, plan: keep, events, dismissed }); } catch { history.pop(); setNotes(NO_ANSWER); return; }
  $('model-badge').textContent = `Model: ${out.model}`;
  receive(out.plan, out.fallback);
  if (!plan) { history.pop(); draw(); }
}

function startDrag(ev) {
  const el = ev.target.closest('.blk'); if (!el) return;
  const b = planBlocks().find((x) => x.id === el.dataset.id);
  if (!b) return;
  if (isCand(b)) { selected = b.id; drawPrompt(); return; }
  if (!el.dataset.drag) return;
  const x0 = ev.clientX, y0 = ev.clientY, colW = $('grid').getBoundingClientRect().width / 7;
  el.setPointerCapture(ev.pointerId); el.classList.add('drag');
  const move = (e) => { el.style.transform = `translate(${e.clientX - x0}px, ${e.clientY - y0}px)`; };
  const up = async (e) => {
    el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up);
    const dx = e.clientX - x0, dy = e.clientY - y0;
    if (Math.abs(dx) < 4 && Math.abs(dy) < 4) { draw(); return; }
    const mins = Math.round(((dy / HOUR) * 60) / 15) * 15, days = Math.round(dx / colW);
    const start = new Date(Date.parse(b.start) + mins * MIN + days * DAY).toISOString();
    snap();
    let out;
    try { out = await post('/api/replan', { plan, events, change: { type: 'drag', blockId: b.id, start } }); } catch { failed(); return; }
    plan = out.plan; setNotes((out.plan.notes ?? []).join(' ') || (out.plan.question ? '' : moves(out.plan)));
    draw();
  };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
}
const moves = (p) => { const m = p.blocks.filter((b) => b.moved).map((b) => b.title); return m.length ? `Moved as a consequence: ${m.join(', ')}.` : ''; };

async function loadShopping() {
  snap();
  try { plan = (await call('/api/scene/shopping')).plan; } catch { failed(); return; }
  hidden = false; selected = null; flash = '';
  setNotes('Moving the shopping trip to the afternoon...'); draw();
  const shop = plan.blocks.find((b) => b.id === 'shop');
  const start = new Date(Date.parse(shop.start) + 4.5 * 3600000).toISOString();
  let res;
  try { res = await post('/api/replan', { plan, events, change: { type: 'drag', blockId: 'shop', start } }); } catch { failed(); return; }
  plan = res.plan; setNotes((res.plan.notes ?? []).join(' ') || (res.plan.question ? '' : moves(res.plan))); draw();
}

function undo() {
  const prev = history.pop(); if (!prev) return;
  ({ events, plan, hidden, flash } = prev); selected = null; setNotes(''); draw();
}

async function init() {
  // No planner behind the page (opened as a file, or the server stopped): say so instead of an empty box.
  try { base = await (await fetch('/api/state')).json(); if (!Array.isArray(base.events)) throw new Error('no state'); } catch { document.body.classList.add('down'); return; }
  weekStart = Date.parse(base.weekStart); events = base.events.map((e) => ({ ...e }));
  $('model-badge').textContent = `Model: ${base.model}`;
  draw();
}

$('ask-form').addEventListener('submit', (e) => { e.preventDefault(); const t = $('ask-input').value; $('ask-input').value = ''; ask(t); });
for (const chip of document.querySelectorAll('.chip')) chip.title = chip.dataset.fill ?? chip.textContent;
for (const chip of document.querySelectorAll('.chip')) chip.addEventListener('click', () => { if (chip.dataset.scene) loadShopping(); else { $('ask-input').value = chip.dataset.fill; $('ask-input').focus(); } });
$('prev').onclick = () => { weekStart -= 7 * DAY; draw(); };
$('next').onclick = () => { weekStart += 7 * DAY; draw(); };
$('undo').onclick = undo;
$('retry').onclick = () => location.reload();
$('reset').onclick = () => { plan = null; history = []; dismissed = false; flash = ''; events = base.events.map((e) => ({ ...e })); weekStart = Date.parse(base.weekStart); setNotes(''); draw(); };
$('calendar').addEventListener('pointerdown', startDrag);
init();
