/**
 * Keeps the web app's display preferences in step with the server
 * (forgejo#200). Which preferences, and why, is `registry.ts`; this module is
 * only the engine, and knows nothing about colours or tables.
 *
 * Rules, in the order they matter:
 *
 * 1. **Load once after sign-in; the server wins.** A section the server holds
 *    replaces this device's value. That is the point of the issue — a phone
 *    opened for the first time shows what was chosen on the computer.
 * 2. **The first device seeds; nothing is wiped.** A section the server does
 *    not hold yet, but this device has a non-default value for, is uploaded
 *    instead of being reset — but only when that value is this account's.
 *    The device records which account its synced sections belong to
 *    (`OWNER_STORAGE_KEY`); when it names another account, the browser is
 *    shared, the value is that account's taste, and the new account starts
 *    from the defaults. A device that has no owner recorded (it synced before
 *    the owner was kept) still seeds, so a single user's choices made before
 *    the sync existed are not wiped.
 * 3. **An edit this device never delivered is not lost.** Every local change
 *    is recorded as pending (persisted, with the instant it was made) until the
 *    server confirms it. A pending change carried over from an earlier visit —
 *    offline, tab closed before the write — is uploaded at the next load if it
 *    is newer than the server's copy. Changes made on THIS page before the
 *    load answered lose to a server copy, because they were made against a
 *    state the user had not seen yet (the stats tab's auto-picked comparison
 *    year is the real case: it would otherwise overwrite the choice from the
 *    other device on every first visit).
 * 4. **Writes are debounced, per changed section, and never roll back.** A
 *    failed write keeps the local value and retries with backoff; a refused
 *    one (400/403/413) keeps the local value and says so once.
 * 5. **No echo.** Applying a server value does not count as a local change,
 *    and a "change" that leaves a section's value as last agreed is ignored.
 * 6. **A write names what it was made on, and a refusal is merged, not lost**
 *    (forgejo#466). Per section the engine keeps the stamp and value last agreed
 *    with the server (the base). A write carries `ifUpdatedAt` = the stamp the
 *    edit was made on; a server that finds another stamp answers `stale`. The
 *    engine then merges base, local and server three ways (`webPrefsMerge.ts`:
 *    a key changed on one side takes that side, on both sides the newer instant
 *    wins — the edit's against the stored stamp), keeps the merged value
 *    pending and sends it again. The base of an undelivered edit is persisted
 *    with it, so it survives a restart. An older server ignores the field; a
 *    record saved before bases existed has none and behaves as before.
 * 7. **A read never travels back in time.** A GET answer for a section older
 *    than the stamp already known (a write overtook it) is ignored.
 * 8. **Nothing is sent after sign-out.** `stop()` cancels every timer and
 *    discards the answer of a request still in flight. Pending changes stay
 *    recorded for the same account; another account discards them.
 */

import { cloneJson, stableStringify, threeWayMerge } from "./webPrefsMerge";

export interface WebPrefSectionDef {
  /** The server's section name (`backend/src/services/webPrefs/sections.ts`). */
  name: string;
  /** This device's current value, JSON-serialisable. */
  read: () => unknown;
  /** Whether `read()` is only the default — used to decide first-device seeding. */
  isDefault: (value: unknown) => boolean;
  /** The value a fresh account starts from; `isDefault(defaultValue)` holds. */
  defaultValue: unknown;
  /** Writes a server value into this device's storage and stores. */
  apply: (value: unknown) => void;
  /** Calls back on every local write of this section. Returns the unsubscribe. */
  subscribe: (onChange: () => void) => () => void;
}

export interface StoredSection {
  value: unknown;
  updatedAt: string;
}

export interface WebPrefsState {
  sections: Record<string, StoredSection>;
  updatedAt: string | null;
}

export interface WebPrefsPutResult extends WebPrefsState {
  stale?: string[];
  dropped?: string[];
}

export interface WebPrefsWrite {
  value: unknown;
  updatedAt: string;
  /** The stamp the edit was made on; `null` = the section did not exist; absent = unconditional. */
  ifUpdatedAt?: string | null;
}

export interface WebPrefsTransport {
  get: () => Promise<WebPrefsState>;
  put: (sections: Record<string, WebPrefsWrite>) => Promise<WebPrefsPutResult>;
}

/** `replaced`: merging was given up and the server's value now applies here too. */
export type WebPrefsFailure = "retrying" | "tooLarge" | "rejected" | "replaced";

export interface WebPrefsSyncOptions {
  sections: readonly WebPrefSectionDef[];
  transport: WebPrefsTransport;
  /** Where pending changes survive a reload — `window.localStorage` in the app. */
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  userId: string;
  /** Told once per kind per page — the UI turns it into a toast. */
  onFailure?: (kind: WebPrefsFailure) => void;
  debounceMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** Consecutive transient failures before the user is told. */
  failuresBeforeNotice?: number;
  now?: () => number;
  warn?: (message: string, detail?: unknown) => void;
}

export interface WebPrefsSync {
  start: () => Promise<void>;
  stop: () => void;
  /** Re-reads the server and applies sections changed elsewhere (tab refocus). */
  refresh: () => Promise<void>;
  /** Sends pending changes now instead of after the debounce. */
  flush: () => Promise<void>;
}

/** The key the pending changes are kept under. Per device, never synced. */
export const PENDING_STORAGE_KEY = "travstats.webPrefs.pending.v1";

/** The account this device's synced sections belong to. Per device, never synced. */
export const OWNER_STORAGE_KEY = "travstats.webPrefs.owner.v1";

/** What an undelivered edit was made on. `value` absent = the section did not exist. */
interface PendingBase {
  value?: unknown;
  stamp: string | null;
}

interface PendingRecord {
  userId: string;
  sections: Record<string, string>;
  /** Absent in records saved before forgejo#466: those edits are sent unconditionally. */
  bases?: Record<string, PendingBase>;
  /** Values sent on the current base whose answer may have been lost (forgejo#466). */
  attempts?: Record<string, unknown[]>;
}

/** Merge rounds for one section before the engine gives up and adopts the server's value. */
const MAX_MERGE_ROUNDS = 5;

/** Attempts remembered per section: enough for a few lost answers, bounded on disk. */
const MAX_ATTEMPTS = 5;

export { stableStringify };

function statusOf(error: unknown): number | null {
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === "number" ? status : null;
}

export function createWebPrefsSync(options: WebPrefsSyncOptions): WebPrefsSync {
  const {
    sections,
    transport,
    storage,
    userId,
    onFailure,
    debounceMs = 1500,
    retryBaseMs = 2000,
    retryMaxMs = 60_000,
    failuresBeforeNotice = 3,
    now = () => Date.now(),
    warn = () => undefined,
  } = options;
  const byName = new Map(sections.map((s) => [s.name, s]));

  let active = false;
  let generation = 0;
  let loaded = false;
  let applying = false;
  let inFlight = false;
  let failures = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribers: Array<() => void> = [];
  const told = new Set<WebPrefsFailure>();
  /** What this device and the server last agreed a section is. */
  const agreed = new Map<string, string>();
  /** What the server last said a section's value is (parsed, for the merge). */
  const baseValues = new Map<string, unknown>();
  /** The stamp of that value; a section the server does not hold has none. */
  const knownStamps = new Map<string, string>();
  /** Section → what its undelivered edit was made on (forgejo#466). */
  const pendingBases = new Map<string, PendingBase>();
  const mergeRounds = new Map<string, number>();
  /** Section → values sent on the current base, newest last (see `PendingRecord.attempts`). */
  const attempts = new Map<string, unknown[]>();
  /** Section → instant of the newest local change the server has not confirmed. */
  let pending: Record<string, string> = {};
  /** Pending changes from an earlier page, read at `start`. */
  let carried: Record<string, string> = {};
  let carriedBases: Record<string, PendingBase> = {};
  let carriedAttempts: Record<string, unknown[]> = {};
  /** Whether this device's synced sections were last another account's (rule 2). */
  let ownedByOther = false;

  const iso = () => new Date(now()).toISOString();

  function tell(kind: WebPrefsFailure): void {
    if (told.has(kind)) return;
    told.add(kind);
    onFailure?.(kind);
  }

  function readPending(): {
    sections: Record<string, string>;
    bases: Record<string, PendingBase>;
    attempts: Record<string, unknown[]>;
  } {
    const none = { sections: {}, bases: {}, attempts: {} };
    try {
      const raw = storage.getItem(PENDING_STORAGE_KEY);
      if (!raw) return none;
      const parsed = JSON.parse(raw) as Partial<PendingRecord>;
      // Another account's unsent edits must never reach this account.
      if (parsed.userId !== userId || typeof parsed.sections !== "object" || !parsed.sections) {
        return none;
      }
      const sections = Object.fromEntries(
        Object.entries(parsed.sections).filter(
          ([name, at]) =>
            byName.has(name) && typeof at === "string" && !Number.isNaN(Date.parse(at))
        )
      );
      const bases: Record<string, PendingBase> = {};
      for (const [name, base] of Object.entries(parsed.bases ?? {})) {
        if (!(name in sections) || typeof base !== "object" || base === null) continue;
        const stamp = (base as PendingBase).stamp;
        if (stamp !== null && (typeof stamp !== "string" || Number.isNaN(Date.parse(stamp)))) {
          continue;
        }
        bases[name] = "value" in base ? { value: base.value, stamp } : { stamp };
      }
      const tried: Record<string, unknown[]> = {};
      for (const [name, list] of Object.entries(parsed.attempts ?? {})) {
        if (name in bases && Array.isArray(list)) tried[name] = list.slice(-MAX_ATTEMPTS);
      }
      return { sections, bases, attempts: tried };
    } catch {
      return none;
    }
  }

  function readOwnedByOther(): boolean {
    try {
      const owner = storage.getItem(OWNER_STORAGE_KEY);
      return owner !== null && owner !== userId;
    } catch {
      // Storage blocked: nothing local survives a reload, so nothing is foreign.
      return false;
    }
  }

  function writeOwner(): void {
    try {
      storage.setItem(OWNER_STORAGE_KEY, userId);
    } catch {
      // Storage blocked: see writePending.
    }
  }

  function writePending(): void {
    try {
      if (Object.keys(pending).length === 0) storage.removeItem(PENDING_STORAGE_KEY);
      else {
        const bases = Object.fromEntries(
          Object.keys(pending)
            .filter((name) => pendingBases.has(name))
            .map((name) => [name, pendingBases.get(name)])
        );
        const tried = Object.fromEntries(
          Object.keys(pending)
            .filter((name) => attempts.has(name))
            .map((name) => [name, attempts.get(name)])
        );
        storage.setItem(
          PENDING_STORAGE_KEY,
          JSON.stringify({ userId, sections: pending, bases, attempts: tried })
        );
      }
    } catch {
      // Storage blocked: the change is still sent this page, it just cannot
      // outlive a reload.
    }
  }

  function clearTimer(timer: ReturnType<typeof setTimeout> | null): null {
    if (timer) clearTimeout(timer);
    return null;
  }

  function scheduleFlush(delay: number): void {
    debounceTimer = clearTimer(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flush();
    }, delay);
  }

  function onLocalChange(name: string): void {
    if (!active || applying) return;
    const section = byName.get(name);
    if (!section) return;
    if (loaded) {
      const local = section.read();
      // An undo of an undelivered edit is still a change: the section stays
      // pending, with a new instant, and the write settles it.
      if (stableStringify(local) === agreed.get(name) && !(name in pending)) return;
      // Nothing on the server and nothing chosen here: a map writing its
      // defaults on mount is not a choice, and uploading it would make those
      // defaults overwrite a customised device at its next load.
      if (!agreed.has(name) && section.isDefault(local)) return;
    }
    if (loaded && !(name in pending)) {
      // The first edit since the last delivery: remember what it was made on.
      pendingBases.set(name, baseOf(name));
    }
    pending = { ...pending, [name]: iso() };
    writePending();
    // Before the load has answered there is nothing to compare against; the
    // load decides (rule 3) and flushes what is left.
    if (loaded && !retryTimer) scheduleFlush(debounceMs);
  }

  /** What the server last agreed this section is, and the stamp it carried. */
  function baseOf(name: string): PendingBase {
    const stamp = knownStamps.get(name) ?? null;
    return baseValues.has(name) ? { value: baseValues.get(name), stamp } : { stamp };
  }

  /** Records `value` (as this device now reads it) as what the server holds under `stamp`. */
  function agree(name: string, value: unknown, stamp: string | undefined): void {
    agreed.set(name, stableStringify(value));
    baseValues.set(name, cloneJson(value));
    if (stamp !== undefined) knownStamps.set(name, stamp);
    else knownStamps.delete(name);
  }

  /** False when this device could not take the value. */
  function applyServer(name: string, value: unknown, stamp?: string): boolean {
    const section = byName.get(name);
    if (!section) return false;
    let applied = true;
    if (stableStringify(section.read()) !== stableStringify(value)) {
      applying = true;
      try {
        section.apply(value);
      } catch (error) {
        applied = false;
        warn(`web prefs: could not apply section ${name}`, error);
      } finally {
        applying = false;
      }
    }
    // A section may swallow a failed write of its own: what it reads now is the proof.
    applied &&= stableStringify(section.read()) === stableStringify(value);
    agree(name, section.read(), stamp);
    return applied;
  }

  function withoutPending(name: string): void {
    if (!(name in pending)) return;
    const next = { ...pending };
    delete next[name];
    pending = next;
    pendingBases.delete(name);
    mergeRounds.delete(name);
    attempts.delete(name);
  }

  function reconcile(state: WebPrefsState, initial: boolean): void {
    for (const section of sections) {
      const { name } = section;
      const server = state.sections[name];
      // An answer that was overtaken by a write of ours (rule 7).
      const known = knownStamps.get(name);
      if (server && known && Date.parse(server.updatedAt) < Date.parse(known)) continue;
      if (initial) {
        if (!server) {
          // Rule 2: nothing on the server yet — seed it from a real choice,
          // and say nothing about a default.
          knownStamps.delete(name);
          baseValues.delete(name);
          const local = section.read();
          if (section.isDefault(local)) withoutPending(name);
          else if (ownedByOther && !(name in pending)) {
            // Another account's taste on a shared browser: seeding it would
            // make it this account's on every device. Start from the defaults.
            applyServer(name, section.defaultValue);
          } else {
            if (!(name in pending)) pending = { ...pending, [name]: iso() };
            // Made on "nothing" — unless an older record carries no base (rule 6).
            if (!pendingBases.has(name) && !(name in carried && !carriedBases[name])) {
              pendingBases.set(name, { stamp: null });
            }
          }
          continue;
        }
        const carriedAt = carried[name];
        const carriedBase = carriedBases[name];
        if (
          carriedAt !== undefined &&
          (carriedBase !== undefined || Date.parse(carriedAt) > Date.parse(server.updatedAt))
        ) {
          // Rule 3: an undelivered edit. With a base it is kept whatever the
          // clocks say — the write is conditional and the server decides; without
          // one it must be newer than the server's copy. Kept pending and uploaded.
          agree(name, server.value, server.updatedAt);
          if (carriedBase) pendingBases.set(name, carriedBase);
          continue;
        }
        withoutPending(name);
        applyServer(name, server.value, server.updatedAt);
        continue;
      }
      // A refresh: adopt what another device changed, unless this device has
      // an edit of its own in the pipeline — the PUT settles that one.
      if (!server || name in pending) continue;
      if (stableStringify(server.value) !== agreed.get(name)) {
        applyServer(name, server.value, server.updatedAt);
      } else {
        knownStamps.set(name, server.updatedAt);
      }
    }
  }

  async function load(gen: number): Promise<void> {
    try {
      const state = await transport.get();
      if (gen !== generation || !active) return;
      reconcile(state, true);
      writeOwner();
      ownedByOther = false;
      loaded = true;
      failures = 0;
      carried = {};
      carriedBases = {};
      writePending();
      if (Object.keys(pending).length > 0) await flush();
    } catch (error) {
      if (gen !== generation || !active) return;
      if (statusOf(error) === 401) return; // the session is gone; sign-out follows
      failures += 1;
      warn("web prefs: could not load from the server", error);
      if (failures >= failuresBeforeNotice) tell("retrying");
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void load(gen);
      }, backoff());
    }
  }

  function backoff(): number {
    return Math.min(retryBaseMs * 2 ** Math.max(0, failures - 1), retryMaxMs);
  }

  /**
   * The server refused a write as stale (rule 6). With a base, merge and keep
   * the result pending for another send; without one — an old record, or the
   * merge keeps failing — adopt the server's value as before.
   */
  function settleStale(name: string, server: StoredSection | undefined, sentAt: string): void {
    const section = byName.get(name)!;
    const base = pendingBases.get(name);
    const rounds = (mergeRounds.get(name) ?? 0) + 1;
    mergeRounds.set(name, rounds);
    if (!server) {
      // The condition named a section the server does not hold: start from nothing.
      pendingBases.set(name, { stamp: null });
      knownStamps.delete(name);
      baseValues.delete(name);
      return;
    }
    if (!base || rounds > MAX_MERGE_ROUNDS) {
      if (base) warn(`web prefs: section ${name} kept changing, giving up on the merge`);
      if (pending[name] === sentAt) {
        withoutPending(name);
        const applied = applyServer(name, server.value, server.updatedAt);
        // Say which value holds here now: the account's, or (not applicable) still this device's.
        if (base) tell(applied ? "replaced" : "rejected");
      } else {
        agree(name, server.value, server.updatedAt);
      }
      return;
    }
    const localWins = Date.parse(pending[name]) > Date.parse(server.updatedAt);
    // A section the server never held was, for this purpose, its defaults: a
    // device that left a key alone has not "changed" it to the default.
    let baseValue = "value" in base ? base.value : section.defaultValue;
    // The server holds a value this device itself sent earlier (its answer was
    // lost): that is no other device's change, so it is the base, and what the
    // user did since — an undo included — wins.
    const serverJson = stableStringify(server.value);
    if ((attempts.get(name) ?? []).some((v) => stableStringify(v) === serverJson)) {
      baseValue = server.value;
    }
    const merged = threeWayMerge(baseValue, section.read(), server.value, localWins);
    if (stableStringify(merged) === stableStringify(server.value)) {
      // Nothing of this device's edit is left to say.
      withoutPending(name);
      applyServer(name, server.value, server.updatedAt);
      return;
    }
    if (stableStringify(merged) !== stableStringify(section.read())) {
      applying = true;
      try {
        section.apply(merged);
      } catch (error) {
        // Sending the unmerged local value on the server's new stamp would
        // overwrite the other device's keys: keep the old base, so the next
        // attempt is refused again (and after the round cap adopts the server).
        warn(`web prefs: could not apply merged section ${name}`, error);
        return;
      } finally {
        applying = false;
      }
    }
    agree(name, server.value, server.updatedAt);
    pendingBases.set(name, { value: cloneJson(server.value), stamp: server.updatedAt });
    attempts.delete(name);
    // An older server compares instants, not stamps: never send below its copy.
    if (Date.parse(pending[name]) < Date.parse(server.updatedAt)) {
      pending = { ...pending, [name]: server.updatedAt };
    }
  }

  async function flush(): Promise<void> {
    debounceTimer = clearTimer(debounceTimer);
    if (!active || !loaded || inFlight) return;
    const names = Object.keys(pending);
    if (names.length === 0) return;

    const gen = generation;
    const sent: Record<string, WebPrefsWrite> = {};
    const sentJson = new Map<string, string>();
    for (const name of names) {
      const value = byName.get(name)!.read();
      const base = pendingBases.get(name);
      sent[name] = { value, updatedAt: pending[name] };
      if (base) sent[name].ifUpdatedAt = base.stamp;
      sentJson.set(name, stableStringify(value));
    }

    // Record what is about to go out before it does: a killed tab must still
    // know that this value may have reached the server.
    for (const name of names) {
      if (!pendingBases.has(name)) continue;
      const list = attempts.get(name) ?? [];
      if (!list.some((v) => stableStringify(v) === sentJson.get(name))) {
        attempts.set(name, [...list, cloneJson(sent[name].value)].slice(-MAX_ATTEMPTS));
      }
    }
    writePending();

    inFlight = true;
    try {
      const result = await transport.put(sent);
      if (gen !== generation || !active) return; // signed out meanwhile
      failures = 0;
      const stale = new Set(result.stale ?? []);
      for (const name of names) {
        const server = result.sections[name];
        if (stale.has(name)) {
          settleStale(name, server, sent[name].updatedAt);
          continue;
        }
        // Delivered — or already stored with this very value (a repeat after a
        // lost answer): the server's stamp is what the next edit is made on.
        mergeRounds.delete(name);
        agree(name, JSON.parse(sentJson.get(name)!), server?.updatedAt);
        if (pending[name] === sent[name].updatedAt) withoutPending(name);
        else if (server) {
          pendingBases.set(name, baseOf(name)); // edited again in flight
          attempts.delete(name);
        }
      }
      for (const name of result.dropped ?? []) {
        warn(`web prefs: the server does not know section ${name}`);
        withoutPending(name);
      }
      writePending();
    } catch (error) {
      if (gen !== generation || !active) return;
      const status = statusOf(error);
      if (status === 401) return;
      if (status === 400 || status === 403 || status === 413) {
        // Refused, and a retry would be refused again. The local value stays;
        // it simply does not follow the user.
        warn(`web prefs: the server refused the write (${status})`, error);
        for (const name of names) {
          if (pending[name] === sent[name].updatedAt) withoutPending(name);
        }
        writePending();
        tell(status === 413 ? "tooLarge" : "rejected");
        return;
      }
      failures += 1;
      warn("web prefs: could not save to the server, will retry", error);
      if (failures >= failuresBeforeNotice) tell("retrying");
      retryTimer = clearTimer(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void flush();
      }, backoff());
    } finally {
      inFlight = false;
      if (active && gen === generation && failures === 0 && Object.keys(pending).length > 0) {
        scheduleFlush(debounceMs);
      }
    }
  }

  async function start(): Promise<void> {
    if (active) return;
    active = true;
    generation += 1;
    loaded = false;
    failures = 0;
    agreed.clear();
    baseValues.clear();
    knownStamps.clear();
    pendingBases.clear();
    mergeRounds.clear();
    const record = readPending();
    carried = record.sections;
    carriedBases = record.bases;
    carriedAttempts = record.attempts;
    attempts.clear();
    for (const [name, list] of Object.entries(carriedAttempts)) attempts.set(name, list);
    ownedByOther = readOwnedByOther();
    pending = { ...carried };
    for (const [name, base] of Object.entries(carriedBases)) pendingBases.set(name, base);
    writePending();
    unsubscribers = sections.map((s) => s.subscribe(() => onLocalChange(s.name)));
    await load(generation);
  }

  function stop(): void {
    if (!active) return;
    active = false;
    generation += 1;
    debounceTimer = clearTimer(debounceTimer);
    retryTimer = clearTimer(retryTimer);
    for (const unsubscribe of unsubscribers) unsubscribe();
    unsubscribers = [];
  }

  async function refresh(): Promise<void> {
    if (!active || !loaded) return;
    const gen = generation;
    try {
      const state = await transport.get();
      if (gen !== generation || !active) return;
      reconcile(state, false);
    } catch (error) {
      // A refresh is a courtesy; the next one, or the next load, will do.
      warn("web prefs: refresh failed", error);
    }
  }

  return { start, stop, refresh, flush };
}
