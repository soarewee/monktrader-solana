import { useEffect, useSyncExternalStore } from "react";

/**
 * A tiny history router for the app's screens: /, /c/:id, /take/:id, /basket/:id, /takes, /wallet, /explore. /why-solana is a
 * separate HTML page (why-solana.html), so links to it are plain <a> tags, not <Link>.
 */
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
window.addEventListener("popstate", notify);

const current = () => location.pathname + location.search;

export function navigate(to: string, replace = false) {
  if (to === current()) return;
  history[replace ? "replaceState" : "pushState"](null, "", to);
  window.scrollTo(0, 0);
  notify();
}

export function usePath(): string {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    current,
  );
}

export function match(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/");
  const a = path.split("?")[0].split("/");
  if (p.length !== a.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(":")) params[p[i].slice(1)] = decodeURIComponent(a[i]);
    else if (p[i] !== a[i]) return null;
  }
  return params;
}

export function query(name: string): string | null {
  return new URLSearchParams(location.search).get(name);
}

export function Link({ to, className, children, onClick }: { to: string; className?: string; children: React.ReactNode; onClick?: () => void }) {
  return (
    <a
      href={to}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        onClick?.();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · Monktrader` : "Monktrader";
  }, [title]);
}
