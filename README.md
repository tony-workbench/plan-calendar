# Plan Calendar

A planner you talk to: say what you need in one sentence, Ask finds the time around your week and shows it on the week and on a small card, and nothing is added until you tap Add.

[Watch the demo](https://tony-workbench.github.io/plan-calendar/) (two minutes, with sound) or [try it live in your browser](https://tony-workbench.github.io/plan-calendar/live/). The video file is [docs/demo.mp4](docs/demo.mp4): a recording of this app, narrated with ElevenLabs; `docs/poster.png` is a frame of it.

This repository was built by an AI roundtable and then assembled by its owner. The goal is in `docs/PRODUCT-DIRECTION.md`.

## What you need

- Node.js 20 or newer

## Run it

1. `npm start`
2. Open http://127.0.0.1:3000
3. Type what you need in Ask (on the right; below the week on a phone).

The page shows the coming seven days of your calendar, with what Ask added filled in and the plan Ask proposes dashed; a block that moves leaves a dotted outline where it was. Ask answers with one small card: its answer in a few words on the first line (`45 min free`, `3 sessions`, `Move together?`), the times and days in your own time zone, and the buttons. The card reads without the week: each day lists what you already had there, in quiet text with its times, and what Ask adds in between, and a moved item says where it was (`was 9:30 - 10:30 AM`). Only the current turn stays in Ask, your sentence and that card; what you added stays on the week. `×` closes Ask and `Ask ⌘K` (or Cmd/Ctrl+K) opens it again; `Start over` clears what this browser saved.

- **One thing** ("find me 45 minutes for a walk after 8 tonight"): `Add`, `Another time` (the next free time after the offer, inside the window you asked for; if that window has nothing else, the offer stays and the card says so), `Not now`.
- **Several things in one sentence** ("tomorrow after 7 pm, an hour to write the plan and half an hour to read"): each is placed after the one before, inside the window you named, with `Add all 2`. Up to five; one that does not fit is named on the card.
- **Something due** ("the lease is due by the 20th"): up to three sessions before the due time, spread over the days, with `Add all 3` and `Not now`. Drag a session on the week to move it, or type "the main work needs an hour more" or "it is due Thursday at 3 pm".
- **Drag a step** on the week (up or down, or to another day) to move it on the 15-minute grid; only the later steps re-plan. A drop onto busy time is taken as you asked and the row says `Overlaps`; only a drop outside the day, before the previous step or after the due time is refused.
- **Move something and what goes with it** ("I can't shop that early, push my grocery run to the afternoon"): the item moves and the items in the same plan (Cooking, Lunch with Sam) are offered in one question: `Move all 3` or `Not now`. The plan keeps its order whichever part you move: parts with no room stay where they are and the card says so; when the rest cannot follow in order, only the item moves. "To tomorrow", "to the next day" or "to Sunday" moves it to another day; "an hour earlier" never ends up later. Unrelated items never move, and items you chose not to move are not asked about again.
- **Not a task** ("what is the capital of France?"): no card.

Every card ends with what it will do (`Not added yet: adds 2 to Personal when you tap Add`); `Undo change` steps back one change while nothing is added. The week is a sample week built around today.

## Your calendar and the draft

- **The calendar.** The page plans against a calendar kept in this browser (`public/calendar.mjs`), filled from the sample week: a Personal calendar and a read-only Work calendar whose work hours repeat on weekdays. It answers like a real calendar connection: it can be signed out, offline or read in part, events have versions, and every write carries a key so it can be looked up later.
- **The draft.** What Ask proposes is a draft (`public/drafts.mjs`), saved in this browser. Each change (a drag, `Another time`, more time) makes a new version; only the version on screen can be added, so a button on an older card, a late answer or another tab never writes.
- **Add.** `Add` reads the calendar again first: connected, online, the target writable, read in full, and nothing changed since the card. If an event changed, Ask plans again and adds nothing. Then it writes item by item and each row says `Added`, `Moved`, `Failed` or `Not sure` (the calendar did not answer). `Try the rest again` writes only what failed; `Check and finish` looks up unanswered items before writing them again, so nothing is written twice. A write is never undone automatically.
- **Not connected.** The card says `Calendar not connected: clashes not checked` and offers `Connect calendar`; connecting reads the calendar and checks the plan again before `Add` appears. Typing "yes" never adds: only the button does.
- **Which calendar.** One calendar per card: your main one, or the one you name ("… on my Family calendar"). Two calendars with the same name are asked about; a read-only calendar cannot be written to.
- **Left out of this version:** deleting events, moving meetings with guests or repeating events (Ask says they stay as they are), writing to several calendars at once and suggesting activities.
- **Try the hard cases** by opening the page with `?calendar=signed-out`, `offline`, `partial`, `read-only`, `twins` (two calendars named Family), `fail` or `unknown` (the next write fails, or lands with no answer). `Start over` returns to the plain sample week.

`tests/acceptance.test.mjs` runs the fifteen acceptance cases (normal use, errors and permissions, saving and two tabs, recovery) against the same two modules.

**Model.** Without a model, sentences are read from recorded model replies (`tests/fixtures/model-replies.json`) or, for new wordings, by a rules parser; nothing leaves your machine. Start with `PLANNER_CLAUDE_LOCAL=1 npm start` to have Claude Sonnet 5.5 read each sentence through the `claude` command already signed in on this machine (no key; `PLANNER_CLAUDE_MODEL` picks another model). With `GEMINI_API_KEY` set instead, Gemini reads it. Only the sentence you type is sent, never your calendar; planning always happens in this code.

## Live demo site

`node scripts/build-site.mjs` builds the GitHub Pages site into `_site/`: the demo video page and, under `live/`, the same page as above. There is no server on GitHub Pages, so `site/local-api.mjs` answers the page's `/api/*` calls in the browser with the same route code (`src/ask/routes.mjs`). It has no model key: the tour's sentences are read from the recorded model replies and other sentences by the rules parser, and nothing typed leaves the page. `.github/workflows/pages.yml` runs the tests, builds the site and publishes it on every push to `master`.

The live page opens with a short guided tour (`site/tour.mjs`, steps in `site/tour-steps.mjs`): a sentence waits in the box and one press sends it, then the card's main button is marked for one tap; two sentences, two taps, and a narrated line after each step (ElevenLabs clips in `site/voice/`). Then the box is yours. "Tour" in the banner starts it again.

## Use it from another app

A host app whose own assistant already understood the sentence sends a structured intent and shows the result in its own card. The routes only plan; adding is the host app's job, after the user taps Add.

`POST /api/plan-preview`

```json
{
  "timeZone": "Europe/London",
  "now": "2026-12-07T09:10:00Z",
  "busy": [{ "start": "2026-12-07T10:00:00Z", "end": "2026-12-07T12:00:00Z", "title": "Lecture" }],
  "intent": { "kind": "slot", "title": "Walk", "minutes": 45, "day": "2026-12-07", "after": "20:00" }
}
```

- `timeZone` is an IANA name; `now` and all times are ISO with `Z` or an offset; `busy` holds up to 500 intervals, each optionally with `id` and `group` (items with the same `group` belong to one plan).
- `intent.kind` is `slot` (`title` up to 120 characters, optional `minutes` 5-480, default 30, `day` as `YYYY-MM-DD`, `after`/`before` as `HH:MM` on the user's clock), `deadline` (`title`, `due`, optional `dueAssumed`, optional `steps` of `{ title, minutes }`, up to 5; default three steps: first pass 60, main work 120, final check 60 minutes), or `move` (`itemId` of a `busy` item, `to` as `HH:MM` or `by` as minutes, optional `day`, optional `declined` ids; the item moves to the nearest free time, and the other items of its `group` keep their order around it, marked `together`; parts with no room stay put and are listed in a `not_all_fit` note, and when the rest cannot follow in order only the item moves, with all other parts in that note; a `to` time already past is refused with `time_passed`). When other parts go with it, `choices` lists each answer that can be done (all, the first two, the item alone) as `{ ids, blocks, notes }`, planned with the parts left behind kept where they are.
- The answer is a proposal: `blocks` (`id`, `title`, `start`, `end`, `step` for deadline sessions, `moved` after a change, `from` and `together` for moves), `window` (the asked-for day and hours), `skipped` (offers already turned down) and `notes`. Send the proposal back unchanged with a change.
- `notes` are short codes the host app turns into its own words: `window_full`, `nothing_free`, `steps_shortened`, `steps_partial`, `due_assumed`, `due_passed`, `no_room_for_change`, `move_not_free`, `no_other_time`, `not_all_fit`, `not_placed` (one of several things, with its `title`), `time_passed`.
- `POST /api/ask/replan` takes `{ proposal, busy, change }`, where `change` is `{ "type": "another" }`, `{ "type": "move", "blockId", "start" }` or `{ "type": "more-time", "blockId", "minutes" }` (5-240). A move must start on the 15-minute grid; a move outside the day, before the previous step, onto another step of the plan or after the due time is refused with `move_not_free` and nothing moves. A move the user makes is otherwise taken as asked: it may sit over busy time, cover a meal or touch an event, and the page marks the row. More time for a slot asked for a window stays inside that window, or the answer is `no_room_for_change`.
- `POST /api/ask/week` takes `{ timeZone }` and answers `{ busy }`, the sample week the page starts from.
- `POST /api/ask` takes `{ text, timeZone, now?, busy?, proposal?, declined? }` and reads the sentence itself; this is what the page above uses. It answers `{ reply, proposal, source, fallback?, busy, timeZone, now }`; without `busy` it plans on the sample week.
- Rules: plans stay between 07:00 and 23:00 on the user's clock and never cross midnight; daytime (09:00-21:00) on any day before the plan is needed comes first, and every start is on a 15-minute grid. Rest is preferred, never enforced: Ask first looks for time that keeps 15 minutes free before and after everything in `busy` and keeps breakfast (07:30-08:00), lunch (12:00-13:00) and dinner (18:30-19:30) free; only when nothing like that is left before the plan is needed does it drop the gap, and meal time comes last. An early or late time is used only when there is no daytime room. Each row says in one word when it gives something up: `Overlaps`, `Breakfast`, `Lunchtime`, `Dinnertime`, `Back-to-back`, `Early` or `Late`. A window the user names is used as asked: an evening from 20:00 or later may run to midnight and does not avoid dinner, and the page does not mark meals, early or late inside it. Sleep is not modelled beyond these hours; the user moves what does not suit them. Errors are `400` with a message that never repeats the input.

The planning code is `src/ask/engine.mjs` (no dependencies), the sentence reader is `src/ask/reader.mjs`, the routes are `src/ask/routes.mjs` (plain functions) and `src/ask/api.mjs` (the Node server's HTTP side), the calendar and the draft are `public/calendar.mjs` and `public/drafts.mjs`, and the page is `public/index.html`, `public/ask.js` and `public/ask.css`.

## Week view

`/demo` is the earlier full-week page. Everything it shows is also in the Ask card above.

Open http://127.0.0.1:3000/demo. The page is a week Preview Calendar with an Ask bar at the bottom. Fixed events are grey and marked `Locked`, proposed blocks are green with a dashed border and marked `New`, and blocks that moved as a consequence of a change are marked `Moved`. Times are shown on your own clock, labelled with your time zone. When a plan reaches past the shown week, a link such as "1 more block next week" jumps there. Four situations can be clicked through:

The examples are written the way a person talks, and each one is a harder case of its situation:

1. **Basic arrangement** (button `A walk tonight`, which fills in the sentence): "Ugh, I have been sitting all day. Can you find me 45 minutes for a walk after 8 tonight?" One 45-minute block appears after 8 PM, clear of events; `Add it` saves it to a fake calendar, `Undo` takes it back.
2. **Deadline back-planning** (button `Get the lease signed`, which fills in the sentence): "My landlord needs the signed lease back by the 20th and I have not even opened it. Can you help me get it done?" The due date is inside a long sentence and the user never says "deadline". Three ordered steps appear before it. Drag a step and only the later steps are re-planned. Type `production needs an hour more` to lengthen a step, or `it is due Thursday at 3 pm` to correct the date.
3. **Related-item adjustment** (button `Push my grocery run to the afternoon`): the page loads a day with Shopping, Cooking, Dinner and tomorrow's groceries and moves Shopping. One merged question names Shopping, Cooking and Dinner with three answers: all, only cooking, no. Only what you confirm moves, unrelated groceries never move, and after `no` the question is not asked again.

Nothing is written to Google Calendar, and nothing is bought or booked.

### What you can try in the week view

Without a key, only the three example buttons work well; other sentences are read by a simple rules parser and may not be understood. With `GEMINI_API_KEY` set (see "How the demo works"), you can type your own sentence in the Ask bar. The calendar is a fixed fake week, not your real one.

Things to type, in your own words:

- **Find time for one thing.** "Can you find me an hour to call my mom tomorrow?", "I need 30 minutes to stretch after 9 tonight", "squeeze in a 20 minute walk". A stated length is used; without one, 30 minutes is assumed. Naming a day that has already passed still gives a block in the future.
- **Something is due.** "My thesis chapter is due next Friday, help me plan the prep", "I have to send the report by the 20th". You get three ordered steps before the due date. If you give no time, 5 PM is assumed and the page says so.
- **Then change it.** After a deadline plan is on screen: "production needs an hour more" (only that step grows, later steps follow), "it is due Thursday at 3 pm" (the whole plan is redone), or drag a step on the calendar (only later steps move).
- **Move related things.** Click the third example button (it loads a day with Shopping, Cooking, Dinner and tomorrow's groceries and moves Shopping), or drag the Shopping block yourself. You get one question: all, only cooking, or no. This one cannot be typed in Ask; it only works by dragging.
- **Say something that is not a task.** "Had hotpot last night, it was great" or "what is the capital of France?" should not create a plan; the page says it could not turn it into one.

What does not work: typing "move the first item later" and anything that needs your real calendar. Write in English, one task per sentence, with the date spelled correctly. Each request calls the model once, about 3 seconds and a fraction of a cent.

### How the week view works

- `public/demo.html` and `public/demo.js` draw the page. They call two routes: `POST /api/plan` for a request typed in Ask and `POST /api/replan` for a drag or an answer.
- `src/demo-api.mjs` holds the routes. The sample calendar is in `src/demo.mjs`; the meal plan is in `src/demo-api.mjs`. `server.mjs` mounts the routes next to `/health`.
- A request goes to `src/planner/approaches/hybrid-live.mjs`. A model only **reads** the text into a small intent (kind, task, length, due date). `src/planner/core.mjs` then plans, asks the single merged question, remembers refusals and checks the rules. If the model reply is unusable, a rules parser reads the request.
- **Recorded or live model.** Without a key, the demo replays the recorded replies in `tests/fixtures/model-replies.json`, so it works offline and gives the same result every time; the badge on the page says `Model: recorded`. With `GEMINI_API_KEY` in the environment (and optionally `GEMINI_MODEL`, default `gemini-4-hydrogen`) it calls the live model and the badge says `Model: live`. The key is read from the environment only.
- **Record the replies again** with the live model: `GEMINI_API_KEY=... npm run record-replies`. It sends the example requests through the same reader and rewrites `tests/fixtures/model-replies.json`. To add an example, add the text to the list in `src/record-replies.mjs` and add a chip in `public/demo.html`.

### Planning against another calendar in the week view

`POST /api/plan` takes `events` (the caller's busy times) and `now` (an ISO time ending in `Z` or an offset; anything else plans in the demo week). Without them it plans in the demo week. [Steward](https://github.com/tony-workbench/steward) uses this: when an email names a due date, it sends a sentence such as "Lease renewal for unit 4B is due by the 20th", its owner's busy times as "Busy" blocks and its own time, and lists the returned times in the owner's digest under names it writes itself. Times are UTC; Steward sends its owner's local wall clock as UTC and converts the answer back. This route writes to no calendar; in Steward, the owner can ask for the suggested times to be added, and those still free go on the owner's calendar.

## Which approach was chosen

`hybrid-live`: the model understands, the code plans and checks. The numbers and the reasons are in `docs/approach-decision.md`; the benchmark that produced them is in `benchmark/`.

## Settings

All optional; `npm start` works with none of them.

| Variable | What it does |
|---|---|
| `PORT` | Port of the local server (default 3000) |
| `PLANNER_CLAUDE_LOCAL=1` | Claude reads each sentence through the signed-in `claude` command; `PLANNER_CLAUDE_MODEL` picks another model, `PLANNER_CLAUDE_BIN` another path to the command |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini reads each sentence |
| `AGENT_OFFLINE=1` | The `agent` approach in the benchmark uses its scripted policy even when a key is set |
| `BENCH_HIDDEN_SEED`, `BENCH_PHRASING=v2` | The owner's hidden benchmark cases; `v2` also needs the private `benchmark/private-phrasings.mjs` |

## Test it

`npm test`

## Benchmark

`node benchmark/run.mjs --approach hybrid --per 50 --out benchmark-results` runs the public cases; `node benchmark/report.mjs benchmark-results/*.jsonl` prints the table. See `benchmark/README.md`.

## Docs

- [Product direction](docs/PRODUCT-DIRECTION.md)
- [Approach decision](docs/approach-decision.md)
- [Benchmark review](docs/benchmark-review.md)
- [Working rules](AGENTS.md)
