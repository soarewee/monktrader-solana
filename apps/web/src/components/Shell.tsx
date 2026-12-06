import { useEffect, useState } from "react";
import { agent } from "../lib/agent";
import { useAuth } from "../lib/auth";
import { Link, navigate, usePath } from "../lib/router";
import { useTakes } from "../lib/store";
import { useTakeSync } from "../lib/takeSync";

/** Header + slide-out menu, the way Supertake lays out its app: logo, "Start a take", account, a drawer of takes. */
/** At this width and up the menu is a fixed sidebar (desktop), below it a slide-out drawer (phone). Matches style.css. */
const DESKTOP = "(min-width: 1024px)";

export function useIsDesktop() {
  const [desktop, setDesktop] = useState(() => window.matchMedia(DESKTOP).matches);
  useEffect(() => {
    const mq = window.matchMedia(DESKTOP);
    const on = () => setDesktop(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return desktop;
}

/** Home's table of contents. Each id is the first section of a group; every section carries its group in
 *  `data-group` (screens/Home.tsx). Shown in the top bar on computers and at the top of the menu on phones. */
const HOME_SECTIONS = [["why", "Why Monktrader"], ["how", "How it works"], ["features", "Features"], ["faq", "FAQ"]];

const scrollToSection = (id: string) =>
  document.getElementById(id)?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

/** The group being read: the last section whose top has passed under the top bar. Null above the first one. */
function useCurrentGroup(on: boolean) {
  const [group, setGroup] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return setGroup(null);
    let frame = 0;
    const update = () => {
      frame = 0;
      let current: string | null = null;
      for (const el of document.querySelectorAll<HTMLElement>("[data-group]")) {
        if (el.getBoundingClientRect().top <= 120) current = el.dataset.group ?? null;
      }
      setGroup(current);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); cancelAnimationFrame(frame); };
  }, [on]);
  return group;
}

/** "+ New take": Home with the take box focused, also when Home is already open. The box flashes so the click
 *  visibly does something even when the user is already looking at it. */
function newTake() {
  navigate("/");
  window.scrollTo(0, 0);
  requestAnimationFrame(() => {
    const input = document.getElementById("take");
    input?.focus({ preventScroll: true });
    const box = input?.closest(".take-field");
    if (!box) return;
    box.classList.remove("flash");
    void (box as HTMLElement).offsetWidth; // restart the animation on repeated clicks
    box.classList.add("flash");
    box.addEventListener("animationend", () => box.classList.remove("flash"), { once: true });
  });
}

export function Shell({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const desktop = useIsDesktop();
  const path = usePath();
  const auth = useAuth();
  const list = useTakes();
  useTakeSync();
  useEffect(() => setOpen(false), [path, desktop]);
  useEffect(() => {
    document.body.style.overflow = open && !desktop ? "hidden" : "";
  }, [open, desktop]);
  const here = path.split("?")[0];
  const group = useCurrentGroup(here === "/");

  const active = list.filter((t) => t.status === "active");
  const drafts = list.filter((t) => t.status === "draft");

  return (
    <>
      <header className="topbar">
        <div className="topbar-in">
          <button className="icon-btn" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
          <Link to="/" className="brand"><img src="/logo.png" alt="monktrader" width="110" height="20" /></Link>
          {here === "/" && (
            <nav className="topbar-sections" aria-label="On this page">
              {HOME_SECTIONS.map(([id, label]) => (
                <a key={id} href={`#${id}`} aria-current={group === id ? "location" : undefined} onClick={(e) => { e.preventDefault(); scrollToSection(id); }}>{label}</a>
              ))}
            </nav>
          )}
          <div className="topbar-right">
            {agent.demo && <span className="pill pill-soft" title="VITE_AGENT_URL is empty, so a scripted agent builds baskets from the live catalog">Demo agent</span>}
            {here !== "/" && <Link to="/" className="start-link">Start a take →</Link>}
            {auth.configured && !auth.authenticated && auth.ready && (
              <button className="btn btn-line btn-sm" onClick={auth.login}>Log in</button>
            )}
          </div>
        </div>
      </header>

      <div className={`scrim ${open ? "on" : ""}`} onClick={() => setOpen(false)} />
      <nav className={`drawer ${open ? "on" : ""}`} aria-label="Menu" aria-hidden={!open && !desktop}>
        <Link to="/" className="drawer-brand"><img src="/logo.png" alt="monktrader" width="121" height="22" /></Link>
        <button className="new-take" onClick={() => { setOpen(false); newTake(); }}>+ New take</button>
        {here === "/" && (
          <div className="drawer-group drawer-sections">
            <p className="eyebrow">On this page</p>
            {HOME_SECTIONS.map(([id, label]) => (
              <a key={id} href={`#${id}`} className={`drawer-item ${group === id ? "on" : ""}`} onClick={(e) => { e.preventDefault(); setOpen(false); requestAnimationFrame(() => scrollToSection(id)); }}>{label}</a>
            ))}
          </div>
        )}
        {active.length > 0 && (
          <div className="drawer-group">
            <p className="eyebrow">Takes</p>
            {active.map((t) => <Link key={t.id} to={`/take/${t.id}`} className={`drawer-item ${here === `/take/${t.id}` ? "on" : ""}`}>{t.title}</Link>)}
          </div>
        )}
        {drafts.length > 0 && (
          <div className="drawer-group">
            <p className="eyebrow">Drafts</p>
            {drafts.slice(0, 8).map((t) => {
              const to = t.proposal ? `/take/${t.id}` : `/c/${t.id}`;
              return <Link key={t.id} to={to} className={`drawer-item ${here === to || here === `/c/${t.id}` ? "on" : ""}`}>{t.title}</Link>;
            })}
          </div>
        )}
        <div className="drawer-spacer" />
        <div className="drawer-group">
          {[["/", "Home"], ["/takes", "Your takes"], ["/explore", "Explore markets"], ["/wallet", "Wallet"]].map(([to, label]) => (
            <Link key={to} to={to} className={`drawer-item ${here === to ? "on" : ""}`}>{label}</Link>
          ))}
          {/* A separate HTML page (why-solana.html) with a copy of this menu. Change it there too when this changes. */}
          <a href="/why-solana" className="drawer-item">Why Solana</a>
        </div>
        <div className="drawer-account">
          {auth.authenticated ? (
            <>
              <span className="muted small">{auth.label}</span>
              <button className="link-btn" onClick={() => void auth.logout()}>Log out</button>
            </>
          ) : auth.configured ? (
            <button className="btn btn-ink" onClick={auth.login}>Log in</button>
          ) : (
            <span className="muted small">Login is off on this build. Set VITE_PRIVY_APP_ID.</span>
          )}
        </div>
      </nav>

      <main className="page">{children}</main>
    </>
  );
}
