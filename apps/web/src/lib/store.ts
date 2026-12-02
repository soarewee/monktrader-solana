import { useSyncExternalStore } from "react";
import type { Take } from "./types";

/**
 * Takes live on this device. The agent keeps no conversation and the backend stores fills, not chats,
 * so the client is where a take's conversation and proposal are remembered.
 */
const KEY = "monktrader.takes.v1";
let cache: Take[] | null = null;
const listeners = new Set<() => void>();

function read(): Take[] {
  if (cache) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(KEY) ?? "[]") as Take[];
  } catch {
    cache = [];
  }
  return cache;
}

function write(next: Take[]) {
  cache = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage full or blocked: keep it in memory for this visit */
  }
  listeners.forEach((l) => l());
}

export const takes = {
  all: read,
  get: (id: string) => read().find((t) => t.id === id),
  byBasket: (basketId: string) => read().find((t) => t.proposal?.basket.id === basketId),
  save(take: Take) {
    const list = read();
    const i = list.findIndex((t) => t.id === take.id);
    write(i < 0 ? [take, ...list] : list.map((t) => (t.id === take.id ? take : t)));
  },
  update(id: string, patch: Partial<Take> | ((t: Take) => Partial<Take>)) {
    const t = takes.get(id);
    if (!t) return;
    takes.save({ ...t, ...(typeof patch === "function" ? patch(t) : patch) });
  },
  discard(id: string) {
    write(read().filter((t) => t.id !== id));
  },
};

export function useTakes(): Take[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
  );
}

export const newId = () => Math.random().toString(36).slice(2, 10);
