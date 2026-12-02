import { describe, expect, it } from "vitest";
import { anySource } from "../src/research.js";
import { EXCLUDED_DOMAINS, PREFERRED_DOMAINS, tavilySearcher } from "../src/tavily.js";

const body = {
  results: [
    { title: "Fed signals faster cuts", url: "https://news.example/fed", content: "snippet [...] snippet", raw_content: "  The Federal Reserve signalled faster rate cuts on Tuesday.\nGold rose to a record.  " },
    { title: "No page text", url: "https://news.example/short", content: "Only the snippet came back for this one.", raw_content: null },
    { title: "Empty", url: "https://news.example/empty", content: "", raw_content: null },
  ],
};

describe("tavily searcher", () => {
  it("sends the query with our key and returns each result's page text", async () => {
    const sent: { url: string; auth: string | null; body: unknown }[] = [];
    const fake = (async (input: URL | RequestInfo, init?: RequestInit) => {
      sent.push({ url: String(input), auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify(body));
    }) as typeof fetch;
    const searcher = tavilySearcher("tvly-test", fake);
    const docs = await searcher.search("Fed rate cuts gold", 2);
    expect(sent).toEqual([
      { url: "https://api.tavily.com/search", auth: "Bearer tvly-test", body: { query: "Fed rate cuts gold", max_results: 2, search_depth: "basic", include_raw_content: "text", include_domains: PREFERRED_DOMAINS, include_domains_mode: "prefer", exclude_domains: EXCLUDED_DOMAINS } },
    ]);
    expect(docs).toEqual([
      { url: "https://news.example/fed", title: "Fed signals faster cuts", text: "The Federal Reserve signalled faster rate cuts on Tuesday.\nGold rose to a record." },
      { url: "https://news.example/short", title: "No page text", text: "Only the snippet came back for this one." },
    ]);
    // The same query is not sent twice.
    await searcher.search("Fed rate cuts gold", 2);
    expect(sent).toHaveLength(1);
  });

  it("waits out a rate limit, and gives up at once when the key has no credits left", async () => {
    let calls = 0;
    const limited = (async () => (++calls === 1 ? new Response("slow", { status: 429, headers: { "retry-after": "2" } }) : new Response(JSON.stringify({ results: [] })))) as typeof fetch;
    const slept: number[] = [];
    expect(await tavilySearcher("k", limited, async (ms) => void slept.push(ms)).search("q")).toEqual([]);
    expect(slept).toEqual([2000]);

    let spent = 0;
    const out = (async () => (spent++, new Response("{}", { status: 432 }))) as typeof fetch;
    const searcher = tavilySearcher("k", out);
    await expect(searcher.search("q")).rejects.toThrow("tavily answered 432");
    // A failure is not cached: the next search asks again.
    await expect(searcher.search("q")).rejects.toThrow("tavily answered 432");
    expect(spent).toBe(2);
  });
});

describe("several sources", () => {
  const one = { search: async () => [{ url: "u1", title: "t1", text: "x" }] };
  const down = { search: async () => Promise.reject(new Error("down")) };
  it("returns pages in source order and survives one source being down", async () => {
    expect((await anySource(one, down, one).search("q")).map((d) => d.url)).toEqual(["u1", "u1"]);
    await expect(anySource(down, down).search("q")).rejects.toThrow("down");
  });
});
