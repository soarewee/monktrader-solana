import { useEffect } from "react";
import { TakePerformance } from "../components/Performance";
import { basketTitle } from "../lib/performance";
import { Link, navigate, useTitle } from "../lib/router";
import { useTakes } from "../lib/store";

/**
 * A practice basket whose take isn't in this browser. A take (its chat, reasons and sources) is kept in the browser
 * that started it; its positions are kept on the account. So on another browser or device, or after this one's
 * storage was cleared, the positions are all there is to show, and this page shows them.
 */
export function Basket({ id }: { id: string }) {
  const title = basketTitle(id) ?? "Practice take";
  useTitle(title);
  // If the take is here after all, its own page says more.
  const mine = useTakes().find((t) => t.proposal?.basket.id === id);
  useEffect(() => {
    if (mine) navigate(`/take/${mine.id}`, true);
  }, [mine]);

  return (
    <div className="stack-lg">
      <header className="stack-sm">
        <h1 className="take-title">{title}</h1>
        <p className="lede">The positions of this take are on your account. Its chat isn't in this browser.</p>
        <Link to="/takes" className="link-btn">← Your takes</Link>
      </header>
      <TakePerformance basketId={id} />
      <p className="fine">
        A take's chat, with the reason and source for each position, is kept in the browser where the take was started. Open Monktrader there to read
        it. The positions and their prices come from your account, so they are the same everywhere.
      </p>
    </div>
  );
}
