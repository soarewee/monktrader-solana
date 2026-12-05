import { Shell } from "./components/Shell";
import { match, usePath } from "./lib/router";
import { Chat } from "./screens/Chat";
import { Explore } from "./screens/Explore";
import { Home } from "./screens/Home";
import { Take } from "./screens/Take";
import { Takes } from "./screens/Takes";
import { Wallet } from "./screens/Wallet";

/**
 * Screens follow Supertake's main flow (team decision 2026-11-25), with a wallet deposit where Supertake has
 * "connect a brokerage":  /  →  /c/:id (chat, proposal, then how much)  →  /take/:id (amount, practice/real, split, activate)
 *                         →  /takes (how it's doing)  ·  /wallet (real-money setup, positions)  ·  /explore (catalog)
 */
export function App() {
  const path = usePath().split("?")[0];
  let screen: React.ReactNode;
  let p: Record<string, string> | null;
  if ((p = match("/c/:id", path))) screen = <Chat key={p.id} id={p.id} />;
  else if ((p = match("/take/:id", path))) screen = <Take key={p.id} id={p.id} />;
  else if (path === "/takes") screen = <Takes />;
  else if (path === "/wallet") screen = <Wallet />;
  else if (path === "/explore") screen = <Explore />;
  else screen = <Home />;
  return <Shell>{screen}</Shell>;
}
