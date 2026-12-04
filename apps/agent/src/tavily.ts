import type { Doc, Searcher } from "./research.js";

/**
 * A web searcher over Tavily (`POST https://api.tavily.com/search`), for what Wikipedia does not state: news,
 * what someone said last week, the pages that connect a person to a habit or a relationship.
 *
 * It asks for each result's page text, not only the snippet, so the quote check in `research.ts` runs against the
 * page as Tavily fetched it. The model's query goes to Tavily; nothing about the user does.
 */
/**
 * Where we would rather find a sentence: wires, papers of record, business and tech press, filings. Tavily ranks
 * these first ("prefer"), and still returns other pages when none of them has the answer.
 */
export const PREFERRED_DOMAINS = [
  "en.wikipedia.org", "reuters.com", "apnews.com", "bloomberg.com", "wsj.com", "ft.com", "nytimes.com", "washingtonpost.com",
  "bbc.com", "theguardian.com", "economist.com", "cnbc.com", "forbes.com", "fortune.com", "businessinsider.com",
  "finance.yahoo.com", "marketwatch.com", "barrons.com", "axios.com", "time.com", "npr.org", "people.com",
  "theverge.com", "techcrunch.com", "wired.com", "theinformation.com", "coindesk.com", "theblock.co", "cointelegraph.com",
  "sec.gov", "federalreserve.gov",
];

/** Never a source: forums and social feeds, where anyone can write the sentence we are looking for. */
export const EXCLUDED_DOMAINS = ["reddit.com", "quora.com", "pinterest.com", "facebook.com", "instagram.com", "tiktok.com", "youtube.com", "medium.com"];

export function tavilySearcher(
  apiKey: string,
  fetchFn: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Searcher {
  // Links on one theme repeat their searches; each query is sent once.
  const asked = new Map<string, Promise<Doc[]>>();
  const call = async (query: string, limit: number): Promise<Doc[]> => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchFn("https://api.tavily.com/search", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        // "text" rather than markdown: link syntax inside a sentence would break the word-for-word quote check.
        body: JSON.stringify({
          query,
          max_results: limit,
          search_depth: "basic",
          include_raw_content: "text",
          include_domains: PREFERRED_DOMAINS,
          include_domains_mode: "prefer",
          exclude_domains: EXCLUDED_DOMAINS,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) {
        const body = (await res.json()) as { results?: { title?: string; url?: string; content?: string; raw_content?: string | null }[] };
        return (body.results ?? [])
          .map((r) => ({ url: r.url ?? "", title: r.title ?? r.url ?? "", text: (r.raw_content || r.content || "").trim() }))
          .filter((doc) => doc.url !== "" && doc.text !== "");
      }
      // 429 is a rate limit and worth one wait. 432/433 mean the key's credits are spent: waiting does not help.
      if (res.status !== 429 || attempt === 2) throw new Error(`tavily answered ${res.status}`);
      const wait = Number(res.headers.get("retry-after"));
      await sleep(Math.min(wait > 0 ? wait * 1000 : 2000 * 2 ** attempt, 10_000));
    }
  };
  return {
    search(query, limit = 3) {
      const key = `${limit}:${query}`;
      if (!asked.has(key)) {
        const pending = call(query, limit);
        asked.set(key, pending);
        // A failed search is not remembered, so the next link can try again.
        pending.catch(() => asked.delete(key));
      }
      return asked.get(key)!;
    },
  };
}
