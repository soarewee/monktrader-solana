import { useEffect } from "react";
import { useAuth } from "./auth";
import { subscribeTakes, syncTakes } from "./store";

/** How long after the last change here before it is sent to the account. */
const SEND_AFTER_MS = 1_500;
/** How often an open page asks the account what other devices changed. */
const ASK_EVERY_MS = 60_000;

/**
 * Keeps the takes in this browser and on the account the same while someone is logged in: reads the account on
 * login and whenever the page comes back into view, and sends each change made here a moment after it is made.
 * A failed sync is silent and tried again on the next change or look; the browser's copy keeps working meanwhile.
 */
export function useTakeSync() {
  const auth = useAuth();
  useEffect(() => {
    if (!auth.authenticated) return;
    const run = (pull: boolean) => void syncTakes(auth.getToken, pull).catch(() => {});
    run(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeTakes(() => {
      clearTimeout(timer);
      timer = setTimeout(() => run(false), SEND_AFTER_MS);
    });
    const look = () => document.visibilityState === "visible" && run(true);
    document.addEventListener("visibilitychange", look);
    const every = setInterval(look, ASK_EVERY_MS);
    return () => {
      clearTimeout(timer);
      unsubscribe();
      document.removeEventListener("visibilitychange", look);
      clearInterval(every);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.authenticated]);
}
