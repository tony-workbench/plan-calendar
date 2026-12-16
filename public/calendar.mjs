// A stand-in for the person's own calendar (Google Calendar or another), with the ways a real one fails:
// not connected, offline, a read-only calendar, a read that came back incomplete, a write that failed and
// a write whose answer never came. The page and the tests talk to it only through these calls, the way the
// app would talk to a calendar connector. Its state lives in `store` (localStorage on the page), so two tabs
// see one calendar.

export class CalendarError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const KEY = 'calendar';
const copy = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

/**
 * @param {{ get(key: string): any, set(key: string, value: any): void }} store
 * @param {{ calendars?: object[], events?: object[] }} [seed] used once, when the store has no calendar yet
 */
export function fakeCalendar(store, seed = {}) {
  const read = () => store.get(KEY);
  const write = (s) => store.set(KEY, s);
  if (!read()) {
    write({
      connected: true, offline: false, partialRead: false,
      calendars: seed.calendars ?? [{ id: 'personal', name: 'Personal', readOnly: false }],
      events: (seed.events ?? []).map((e) => ({ calendarId: 'personal', ...e, version: 1 })),
      log: {}, // opKey → { op, eventId }: every write that landed, so a retry can look before it writes again
      faults: [], writes: 0, nextId: 1,
    });
  }

  const ready = (s) => {
    if (!s.connected) throw new CalendarError('not_connected');
    if (s.offline) throw new CalendarError('offline');
  };
  // A fault set for the next write of this kind: `fail` writes nothing; `unknown` loses the answer,
  // after writing (`wrote: true`) or before.
  const fault = (s, op) => {
    const i = s.faults.findIndex((f) => f.op === op || f.op === '*');
    if (i < 0) return null;
    const [f] = s.faults.splice(i, 1);
    return f;
  };
  function land(s, op, opKey, apply) {
    const f = fault(s, op);
    if (f?.mode === 'fail') { write(s); throw new CalendarError('failed'); }
    if (f?.mode === 'unknown' && !f.wrote) { write(s); throw new CalendarError('unknown'); }
    const eventId = apply();
    s.writes += 1;
    if (opKey) s.log[opKey] = { op, eventId };
    write(s);
    if (f?.mode === 'unknown') throw new CalendarError('unknown');
    return copy(s.events.find((e) => e.id === eventId) ?? { id: eventId, removed: true });
  }
  const writable = (s, calendarId) => {
    const cal = s.calendars.find((c) => c.id === calendarId);
    if (!cal) throw new CalendarError('not_found');
    if (cal.readOnly) throw new CalendarError('read_only');
  };

  return {
    /** Whether the app may read and write, without touching the network. */
    status() { const s = read(); return { connected: s.connected, offline: s.offline }; },
    async calendars() { const s = read(); ready(s); return copy(s.calendars); },
    /** Events between two ISO times. `complete` is false when part of the calendar could not be read. */
    async list(from, to) {
      const s = read(); ready(s);
      const a = Date.parse(from), z = Date.parse(to);
      // A calendar shared as free/busy only shows "Busy": its titles and details are never read.
      const busyOnly = new Set(s.calendars.filter((c) => c.busyOnly).map((c) => c.id));
      const events = s.events.filter((e) => Date.parse(e.end) > a && Date.parse(e.start) < z)
        .map((e) => (busyOnly.has(e.calendarId) ? { id: e.id, calendarId: e.calendarId, start: e.start, end: e.end, version: e.version, title: 'Busy' } : e));
      return { events: copy(s.partialRead ? events.filter((_, i) => i % 2 === 0) : events), complete: !s.partialRead };
    },
    async get(id) { const s = read(); ready(s); return copy(s.events.find((e) => e.id === id) ?? null); },
    /** The write a key stands for, if it landed. */
    async findOp(opKey) { const s = read(); ready(s); return s.log[opKey] ? copy(s.log[opKey]) : null; },

    async create(calendarId, { title, start, end }, opKey) {
      const s = read(); ready(s); writable(s, calendarId);
      if (opKey && s.log[opKey]) return copy(s.events.find((e) => e.id === s.log[opKey].eventId)); // already there
      return land(s, 'create', opKey, () => {
        const id = `new-${s.nextId++}`;
        s.events.push({ id, calendarId, title, start, end, version: 1, by: 'planner' });
        return id;
      });
    },
    /** Moves an event. Everything else about it stays. Refused when it changed since `ifVersion`. */
    async update(id, { start, end }, { ifVersion, opKey } = {}) {
      const s = read(); ready(s);
      const e = s.events.find((x) => x.id === id);
      if (opKey && s.log[opKey]) return copy(e);
      if (!e) throw new CalendarError('not_found');
      writable(s, e.calendarId);
      if (ifVersion !== undefined && e.version !== ifVersion) throw new CalendarError('changed');
      return land(s, 'update', opKey, () => { Object.assign(e, { start, end, version: e.version + 1 }); return id; });
    },
    async remove(id, { ifVersion, opKey } = {}) {
      const s = read(); ready(s);
      if (opKey && s.log[opKey]) return { id, removed: true };
      const i = s.events.findIndex((x) => x.id === id);
      if (i < 0) throw new CalendarError('not_found');
      writable(s, s.events[i].calendarId);
      if (ifVersion !== undefined && s.events[i].version !== ifVersion) throw new CalendarError('changed');
      return land(s, 'remove', opKey, () => { s.events.splice(i, 1); return id; });
    },

    // ---- for the tests and the demo's trouble switches: what happens outside the app ----
    set(patch) { const s = read(); write({ ...s, ...patch }); },
    setCalendars(calendars) { const s = read(); s.calendars = calendars; write(s); },
    failNext(op, mode = 'fail', wrote = false) { const s = read(); s.faults.push({ op, mode, wrote }); write(s); },
    /** Someone changes or deletes an event in their calendar app. */
    editOutside(id, patch) { const s = read(); const e = s.events.find((x) => x.id === id); Object.assign(e, patch, { version: e.version + 1 }); write(s); },
    removeOutside(id) { const s = read(); s.events = s.events.filter((x) => x.id !== id); write(s); },
    addOutside(event) { const s = read(); s.events.push({ calendarId: 'personal', ...event, version: 1 }); write(s); },
    peek() { return copy(read()); },
  };
}

/** A store in memory, for the tests and for a page that cannot use localStorage. */
export function memoryStore() {
  const m = new Map();
  return { get: (k) => (m.has(k) ? copy(m.get(k)) : undefined), set: (k, v) => m.set(k, copy(v)), delete: (k) => m.delete(k) };
}
