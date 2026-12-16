// The guided tour of the live demo (the GitHub Pages copy only): a sentence waits in the box, read-only, and
// one press sends it; then the card's main button is marked, and one tap adds. A narrated line plays after
// each step. Then the box is yours.
import { STEPS } from './tour-steps.mjs';

const KEY = 'planner.tour';
const html = document.documentElement;
const set = (v) => { try { sessionStorage.setItem(KEY, v); } catch { /* private mode */ } };

// The tour starts from a clean sample week; this runs before the page script reads what was added. A second
// tab, or a visit after the tour, keeps what is there ("Tour" in the banner starts over on purpose).
const fresh = sessionStorage.getItem(KEY) === 'on' || (sessionStorage.getItem(KEY) === null && localStorage.getItem('calendar') === null);
if (!fresh) set('off');
if (fresh) {
  for (const k of Object.keys(localStorage)) if (k.startsWith('planner.') || k === 'calendar') localStorage.removeItem(k);
  html.dataset.tour = '1';
}

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
const input = () => document.getElementById('ask-input');
const sendButton = () => document.querySelector('#ask-form .send');
const restart = () => { set('on'); document.getElementById('reset').click(); };

let step = 0;
let waiting = false;
let touched = false;  // browsers allow sound only after a press
let muted = false;
let playing = null;
const what = el('p', 'tour');
const caption = el('p', 'tour-caption');

function hush() {
  playing?.pause();
  playing = null;
  caption.remove();
}

// The words of the clip stay under the card for as long as it plays.
function speak({ after, caption: words }) {
  hush();
  if (muted || !touched) return;
  const clip = new Audio(`voice/${after}.mp3`);
  playing = clip;
  caption.textContent = words;
  document.getElementById('ask-form').before(caption);
  const done = () => { if (playing === clip) hush(); };
  clip.onended = done;
  clip.play().catch(done);
}

// The main button of the newest card (Add, Add all 2, Move all 3...).
const mainButton = () => [...document.querySelectorAll('#thread .actions button.primary')].pop();

function draw() {
  const s = STEPS[step];
  input().readOnly = true;
  document.querySelector('.tour-mark')?.classList.remove('tour-mark');
  if (s.tap && mainButton()) {
    input().value = '';
    what.textContent = `${step + 1} of ${STEPS.length}: tap ${mainButton().textContent}.`;
    mainButton().classList.add('tour-mark');
    return;
  }
  if (s.tap) { step += 1; if (step === STEPS.length) finish(); else draw(); return; } // nothing to tap: skip
  what.textContent = `${step + 1} of ${STEPS.length}: press ↑ to send.`;
  input().value = s.say;
  sendButton().classList.add('tour-mark');
}

function finish() {
  set('off');
  delete html.dataset.tour;
  document.querySelector('.tour-mark')?.classList.remove('tour-mark');
  input().readOnly = false;
  input().value = '';
  what.remove();
}

function start() {
  document.getElementById('ask-form').before(what);
  const thread = document.getElementById('thread');
  let timer = 0;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!waiting && STEPS[step]?.tap && html.dataset.tour && !mainButton()?.classList.contains('tour-mark')) { draw(); return; } // the card was drawn again
      if (!waiting || thread.querySelector('.msg.thinking')) return;
      waiting = false;
      speak(STEPS[step]);
      step += 1;
      if (step === STEPS.length) finish(); else draw();
    }, 350);
  }).observe(thread, { childList: true, subtree: true });
  document.getElementById('ask-form').addEventListener('submit', () => {
    if (!html.dataset.tour || STEPS[step].tap) return;
    waiting = true;
    sendButton().classList.remove('tour-mark');
  }, true);
  thread.addEventListener('click', (e) => {
    if (html.dataset.tour && STEPS[step].tap && e.target.closest('button.primary')) waiting = true;
  }, true);
  draw();
}

// The banner itself is written into the page by scripts/build-site.mjs, so nothing moves down when this loads.
function banner() {
  const action = document.querySelector('.tour-banner button');
  if (!html.dataset.tour) { action.onclick = restart; return; }
  action.textContent = 'Sound on';
  action.onclick = () => {
    muted = !muted;
    action.textContent = muted ? 'Sound off' : 'Sound on';
    if (muted) hush();
  };
}

for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, () => { touched = true; }, { capture: true, once: true });
window.addEventListener('load', () => { banner(); if (html.dataset.tour) start(); });
