import { useSyncExternalStore } from "react";
import { backend } from "./api";
import type { Take } from "./types";

/**
 * The user's takes: chat, proposal, amount, draft or active. They belong to the account (decision 2026-12-06): this
 * browser keeps a copy so the app opens at once and works logged out, and `syncTakes` keeps that copy and the
 * backend's (`/v1/takes`) the same. Two devices can edit one take; the later edit wins, whole take at a time.
 */
const KEY = "monktrader.takes.v1";
/** Takes deleted here that the account has not heard about yet: id → when. */
const GONE_KEY = "monktrader.takes.gone.v1";
/** What the account has of each take, as far as this browser knows: id → `updatedAt`. */
const SYNCED_KEY = "monktrader.takes.synced.v1";
/** Whose takes this browser holds. Another account logging in starts from its own. */
const OWNER_KEY = "monktrader.takes.owner.v1";

let cache: Take[] | null = null;
const listeners = new Set<() => void>();

function load<T>(key: string, empty: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? empty;
  } catch {
    return empty;
  }
}
function keep(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: keep it in memory for this visit */
  }
}

/**
 * "Invest again" used to turn a running take back into a draft, so it was listed under Drafts while its positions
 * were open. A draft that was invested once is that case: it is running, with the amount step open again.
 */
const mend = (t: Take): Take => (t.status === "draft" && t.activatedAt ? { ...t, status: "active", again: true } : t);

function read(): Take[] {
  return (cache ??= load<Take[]>(KEY, []).map(mend));
}

function write(next: Take[]) {
  cache = next;
  keep(KEY, next);
  listeners.forEach((l) => l());
}

/** When a take was last changed. Takes saved before they followed the account have only their start time. */
const stamp = (t: Take) => t.updatedAt ?? t.createdAt ?? 0;

export const takes = {
  all: read,
  get: (id: string) => read().find((t) => t.id === id),
  byBasket: (basketId: string) => read().find((t) => t.proposal?.basket.id === basketId),
  save(take: Take) {
    const list = read();
    const next = { ...take, updatedAt: Date.now() };
    const i = list.findIndex((t) => t.id === take.id);
    write(i < 0 ? [next, ...list] : list.map((t) => (t.id === take.id ? next : t)));
  },
  update(id: string, patch: Partial<Take> | ((t: Take) => Partial<Take>)) {
    const t = takes.get(id);
    if (!t) return;
    takes.save({ ...t, ...(typeof patch === "function" ? patch(t) : patch) });
  },
  discard(id: string) {
    keep(GONE_KEY, { ...load<Record<string, number>>(GONE_KEY, {}), [id]: Date.now() });
    write(read().filter((t) => t.id !== id));
  },
};

export function subscribeTakes(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useTakes(): Take[] {
  return useSyncExternalStore(subscribeTakes, read);
}

export const newId = () => Math.random().toString(36).slice(2, 10);

// --- the account's copy ---

interface RemoteTake {
  id: string;
  updatedAt: number;
  deleted: boolean;
  data: Take | null;
}

/** A request is kept under this size; the backend refuses a single take over 400 kB. */
const BATCH_BYTES = 300_000;
const MAX_TAKE_BYTES = 380_000;

let running: Promise<void> | null = null;
let queued: { pull: boolean } | null = null;

/**
 * Brings this browser and the account to the same takes. `pull` reads the account first (on login, and when the
 * page comes back into view); without it only what changed here is sent. One sync runs at a time.
 */
export function syncTakes(getToken: () => Promise<string | null>, pull = true): Promise<void> {
  if (running) {
    queued = { pull: pull || !!queued?.pull };
    return running;
  }
  running = sync(getToken, pull).finally(() => {
    running = null;
    const next = queued;
    queued = null;
    if (next) void syncTakes(getToken, next.pull).catch(() => {});
  });
  return running;
}

async function sync(getToken: () => Promise<string | null>, pull: boolean) {
  const token = await getToken();
  if (!token) return;
  let synced = load<Record<string, number>>(SYNCED_KEY, {});
  let gone = load<Record<string, number>>(GONE_KEY, {});

  if (pull) {
    const remote = await backend<{ owner: string; takes: RemoteTake[] }>(token, "/v1/takes");
    const owner = load<string | null>(OWNER_KEY, null);
    if (owner && owner !== remote.owner) {
      // Another account used this browser before: its takes are on its account, not this one's.
      synced = {};
      gone = {};
      keep(GONE_KEY, gone);
      write([]);
    }
    keep(OWNER_KEY, remote.owner);
    let list = read();
    let changed = false;
    for (const r of remote.takes) {
      const local = list.find((t) => t.id === r.id);
      if ((gone[r.id] ?? -1) >= r.updatedAt) continue; // deleted here after that; the delete is sent below
      if (r.deleted || !r.data) {
        if (local && stamp(local) <= r.updatedAt) {
          list = list.filter((t) => t.id !== r.id);
          changed = true;
        }
        if (!local || stamp(local) <= r.updatedAt) synced[r.id] = r.updatedAt;
      } else if (!local || stamp(local) < r.updatedAt) {
        const take = mend({ ...r.data, id: r.id, updatedAt: r.updatedAt });
        list = local ? list.map((t) => (t.id === r.id ? take : t)) : [...list, take];
        synced[r.id] = r.updatedAt;
        changed = true;
      } else if (stamp(local) === r.updatedAt) synced[r.id] = r.updatedAt;
    }
    if (changed) write([...list].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)));
  }

  // Send what the account does not have yet. A reply still on its way (`pending`) belongs to this browser alone.
  const out: { id: string; updatedAt: number; deleted?: true; data?: Take }[] = [];
  for (const t of read()) {
    if (synced[t.id] === stamp(t)) continue;
    const { pending: _pending, ...data } = t;
    if (JSON.stringify(data).length > MAX_TAKE_BYTES) continue;
    out.push({ id: t.id, updatedAt: stamp(t), data });
  }
  for (const [id, at] of Object.entries(gone)) if (!read().some((t) => t.id === id)) out.push({ id, updatedAt: at, deleted: true });
  while (out.length > 0) {
    const batch: typeof out = [];
    let bytes = 0;
    while (out.length > 0 && batch.length < 20 && (batch.length === 0 || bytes + JSON.stringify(out[0]).length <= BATCH_BYTES)) {
      bytes += JSON.stringify(out[0]).length;
      batch.push(out.shift()!);
    }
    await backend(token, "/v1/takes", { takes: batch });
    for (const t of batch) {
      synced[t.id] = t.updatedAt;
      if (t.deleted) delete gone[t.id];
    }
    keep(SYNCED_KEY, synced);
    keep(GONE_KEY, gone);
  }
  keep(SYNCED_KEY, synced);
}
