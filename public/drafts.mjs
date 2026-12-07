// Drafts: what Ask proposes, kept apart from the calendar until the person taps Add on the latest preview.
//
// - A draft has a version. Every edit or step back makes a new version and a new confirm token, so a button
//   on an older preview, a late answer or another tab can never write.
// - "Undo" steps back through unwritten draft edits only. After a write the draft leaves its history:
//   further changes start a new preview.
// - Confirm checks the calendar again first (connected, online, target writable, nothing changed since the
//   preview, a complete read). Then it writes item by item and records each result: done, failed, or
//   unknown (the calendar never answered). A retry looks up unknown items before writing them again and never
//   repeats a done item.
// - Nothing here writes to the calendar except confirm and retry.
// Pure ES module: the page and the tests use the same code.

const KEY = 'planner.draft';
const rid = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).slice(0, 36);
const overlaps = (a, b) => Date.parse(a.start) < Date.parse(b.end) && Date.parse(a.end) > Date.parse(b.start);

/** Refuses what the first version does not change: meetings with guests and repeating events. */
export function outOfScope(proposal, events) {
  if (proposal?.kind !== 'move') return null;
  const byId = new Map(events.map((e) => [e.id, e]));
  for (const b of proposal.blocks) {
    const e = byId.get(b.id);
    if (e?.attendees?.length) return 'meeting';
    if (e?.recurrence) return 'repeating';
  }
  return null;
}

/** The calendar a sentence names ("on my Work calendar"). Never a guess: two of the same name are asked about. */
export function pickTarget(calendars, name) {
  const writable = calendars.filter((c) => !c.readOnly);
  if (!name) {
    const home = calendars.find((c) => c.primary) ?? writable[0];
    return home ? { target: home } : { none: true };
  }
  const same = calendars.filter((c) => c.name.toLowerCase() === name.toLowerCase());
  if (!same.length) return { none: true, name };
  if (same.length > 1) return { ask: same };
  if (same[0].readOnly) return { readOnly: same[0] };
  return { target: same[0] };
}

/**
 * @param {{ get(k: string): any, set(k: string, v: any): void }} store
 * @param {ReturnType<import('./calendar.mjs').fakeCalendar>} calendar
 */
export function createDrafts(store, calendar) {
  const load = () => {
    const d = store.get(KEY);
    if (d === undefined || d === null) return null;
    if (typeof d !== 'object' || !d.id || !Number.isInteger(d.version) || !d.proposal) return { lost: true };
    return d;
  };
  const save = (d) => { store.set(KEY, { ...d, updatedAt: Date.now() }); return d; };
  // Compare-and-set: only the draft and version the caller saw may change.
  const take = (id, version) => {
    const d = load();
    if (!d || d.lost || d.id !== id) return { error: 'gone', draft: d };
    if (d.version !== version) return { error: 'stale', draft: d };
    return { draft: d };
  };
  const next = (d, patch) => save({ ...d, ...patch, version: d.version + 1, token: rid() });

  // The writes a draft stands for. A move uses the event's real time from the calendar as "from".
  function plannedOps(d, pick) {
    const p = d.proposal;
    if (p.kind === 'move') {
      const choice = p.choices?.find((c) => c.ids.length === pick) ?? { blocks: p.blocks };
      return choice.blocks.map((b, i) => ({ key: `${d.id}:${d.version}:${i}`, type: 'update', eventId: b.id, title: b.title, start: b.start, end: b.end, from: d.basis?.[b.id], status: 'pending' }));
    }
    return p.blocks.map((b, i) => ({ key: `${d.id}:${d.version}:${i}`, type: 'create', title: b.title, start: b.start, end: b.end, status: 'pending' }));
  }

  // Before writing: is the preview still what the calendar would get?
  async function recheck(d, ops) {
    const st = calendar.status();
    if (!st.connected) return 'not_connected';
    if (st.offline) return 'offline';
    if (!d.checked) return 'unchecked';
    const cal = (await calendar.calendars()).find((c) => c.id === d.target);
    if (!cal) return 'no_target';
    if (cal.readOnly) return 'read_only';
    for (const op of ops.filter((o) => o.type === 'update')) {
      const e = await calendar.get(op.eventId);
      if (!e || e.version !== op.from?.version) return 'changed';
      // Out of scope however it got here (a guest or a repeat added since the preview).
      if (e.attendees?.length) return 'meeting';
      if (e.recurrence) return 'repeating';
    }
    const creates = ops.filter((o) => o.type === 'create');
    if (creates.length) {
      const from = creates.reduce((m, o) => (o.start < m ? o.start : m), creates[0].start);
      const to = creates.reduce((m, o) => (o.end > m ? o.end : m), creates[0].end);
      const { events, complete } = await calendar.list(from, to);
      if (!complete) return 'incomplete';
      const seen = new Map((d.seen ?? []).map((s) => [s.id, s.version]));
      if (events.some((e) => seen.get(e.id) !== e.version && creates.some((o) => overlaps(o, e)))) return 'changed';
    }
    return null;
  }

  async function run(d, ops) {
    for (const op of ops) {
      if (op.status === 'done') continue; // never replayed
      try {
        if (op.status === 'unknown') {
          // The answer was lost: look before writing again.
          const landed = await calendar.findOp(op.key);
          if (landed) { op.status = 'done'; op.eventId = landed.eventId; save({ ...d, ops }); continue; }
          if (op.type === 'update') {
            const e = await calendar.get(op.eventId);
            if (!e) { op.status = 'failed'; op.error = 'gone'; save({ ...d, ops }); continue; }
            if (e.start === op.start && e.end === op.end) { op.status = 'done'; save({ ...d, ops }); continue; }
            if (e.version !== op.from?.version) { op.status = 'failed'; op.error = 'changed'; save({ ...d, ops }); continue; }
          }
        }
        const out = op.type === 'create'
          ? await calendar.create(d.target, { title: op.title, start: op.start, end: op.end }, op.key)
          : await calendar.update(op.eventId, { start: op.start, end: op.end }, { ifVersion: op.from?.version, opKey: op.key });
        op.status = 'done'; op.eventId = out.id; delete op.error;
      } catch (err) {
        op.status = err?.code === 'unknown' ? 'unknown' : 'failed';
        op.error = err?.code ?? 'failed';
      }
      save({ ...d, ops });
    }
    const status = ops.every((o) => o.status === 'done') ? 'done' : ops.some((o) => o.status === 'unknown') ? 'unknown' : 'partial';
    return save({ ...d, ops, status });
  }

  return {
    /** The draft this browser left, if any; `{ lost: true }` when it could not be read back. */
    current: load,

    /** A new preview. It replaces an older preview; a write in progress is never replaced. */
    start({ request, lead, proposal, checked, coverage, target, targetName, basis = {}, seen = [] }) {
      const old = load();
      if (old && !old.lost && old.status === 'writing') return { error: 'busy', draft: old };
      return { draft: save({ id: rid(), version: 1, token: rid(), status: 'preview', request, lead, proposal, history: [], checked: Boolean(checked), coverage, target, targetName, basis, seen }) };
    },

    /** A change to the preview. A late or old answer (wrong version) is refused. */
    edit(id, version, proposal, extra = {}) {
      const t = take(id, version);
      if (t.error) return t;
      if (t.draft.status !== 'preview') return { error: 'closed', draft: t.draft };
      return { draft: next(t.draft, { ...extra, proposal, history: [...t.draft.history, { proposal: t.draft.proposal, lead: t.draft.lead, checked: t.draft.checked, coverage: t.draft.coverage, basis: t.draft.basis, seen: t.draft.seen }] }) };
    },

    /** The same plan read again from the calendar (after connecting, or when it changed): a new version, so
     *  an older confirm is dead, but not an edit of the person's, so it adds no undo step. */
    refresh(id, version, proposal, extra = {}) {
      const t = take(id, version);
      if (t.error) return t;
      if (t.draft.status !== 'preview') return { error: 'closed', draft: t.draft };
      return { draft: next(t.draft, { ...extra, proposal }) };
    },

    /** Steps back one unwritten edit. The old preview's confirm does not come back: the version moves on. */
    undo(id, version) {
      const t = take(id, version);
      if (t.error) return t;
      const d = t.draft;
      if (d.status !== 'preview' || !d.history.length) return { error: 'nothing', draft: d };
      const prev = d.history[d.history.length - 1];
      return { draft: next(d, { ...prev, history: d.history.slice(0, -1) }) };
    },

    /** Not now: the calendar is not touched. */
    discard(id) {
      const d = load();
      if (!d || d.lost || d.id !== id || d.status !== 'preview') return { error: 'gone', draft: d };
      return { draft: save({ ...d, status: 'discarded' }) };
    },

    /** Writes the preview the person saw: only with its own version and token. */
    async confirm(id, version, token, { pick } = {}) {
      const d = load();
      if (!d || d.lost || d.id !== id) return { error: 'gone', draft: d };
      if (['done', 'partial', 'unknown'].includes(d.status) && d.version === version) return { draft: d, repeated: true };
      if (d.version !== version || d.token !== token) return { error: 'stale', draft: d };
      if (d.status === 'writing') return { error: 'busy', draft: d };
      if (d.status !== 'preview') return { error: 'closed', draft: d };
      const ops = plannedOps(d, pick);
      if (!ops.length) return { error: 'nothing', draft: d };
      const problem = await recheck(d, ops);
      if (problem) {
        // A change outside the app ends this preview: it has to be planned and confirmed again.
        if (problem === 'changed') return { error: problem, draft: save({ ...d, status: 'stale' }) };
        return { error: problem, draft: d };
      }
      // Another tab may have confirmed while this one was checking.
      const again = load();
      if (again?.id !== d.id || again.version !== d.version || again.token !== d.token || again.status !== 'preview') return { draft: again, repeated: true };
      const writing = save({ ...d, status: 'writing', ops });
      return { draft: await run(writing, ops) };
    },

    /** Finishes what failed or went unanswered, or a write the page was closed during. Done items are not written again. */
    async retry(id) {
      const d = load();
      if (!d || d.lost || d.id !== id || !['partial', 'unknown', 'writing'].includes(d.status) || !d.ops) return { error: 'gone', draft: d };
      const st = calendar.status();
      if (!st.connected) return { error: 'not_connected', draft: d };
      if (st.offline) return { error: 'offline', draft: d };
      return { draft: await run(save({ ...d, status: 'writing' }), d.ops.map((o) => ({ ...o }))) };
    },
  };
}
