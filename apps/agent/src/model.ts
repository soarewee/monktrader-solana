import type { z } from "zod";

/**
 * The language model behind the agent. The team picked "a Qwen-like open model" (11/21) without fixing the
 * version or the host, so the agent only depends on this one method and any OpenAI-compatible endpoint fits.
 */
export interface Model {
  complete(request: { system: string; user: string }): Promise<string>;
}

/**
 * Asks for JSON and checks it against `schema`. A model that answers with the wrong shape gets the error
 * back once; after that we throw rather than guess what it meant.
 */
export async function askJson<S extends z.ZodTypeAny>(
  model: Model,
  schema: S,
  request: { system: string; user: string },
): Promise<z.infer<S>> {
  const system = `${request.system}\n\nAnswer with one JSON object and nothing else.`;
  let user = request.user;
  let problem = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await model.complete({ system, user });
    const parsed = schema.safeParse(extractJson(reply));
    if (parsed.success) return parsed.data;
    problem = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");
    user = `${request.user}\n\nYour previous answer was rejected: ${problem}\nAnswer again with valid JSON.`;
  }
  throw new Error(`model did not return the expected JSON: ${problem}`);
}

/** Takes the JSON object out of a reply that may wrap it in a code fence or a sentence. */
export function extractJson(reply: string): unknown {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(reply.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

export interface OpenAiCompatibleConfig {
  /** Up to and including `/v1`, e.g. a vLLM server or a hosted Qwen endpoint. */
  baseUrl: string;
  apiKey?: string;
  model: string;
  /** A call that takes longer fails, so one stuck request cannot hang a basket. Defaults to two minutes. */
  timeoutMs?: number;
  /**
   * Extra fields for the request body, for what only some hosts understand: on OpenRouter,
   * `{ "reasoning": { "enabled": false }, "provider": { "order": ["together"] } }`.
   */
  extraBody?: Record<string, unknown>;
  fetch?: typeof fetch;
}

export function openAiCompatible(config: OpenAiCompatibleConfig): Model {
  const fetchFn = config.fetch ?? fetch;
  const url = `${config.baseUrl.replace(/\/$/, "")}/chat/completions`;
  return {
    async complete({ system, user }) {
      const res = await fetchFn(url, {
        method: "POST",
        signal: AbortSignal.timeout(config.timeoutMs ?? 120_000),
        headers: {
          "content-type": "application/json",
          ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
        },
        body: JSON.stringify({
          ...config.extraBody,
          model: config.model,
          temperature: 0.2,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
      });
      if (!res.ok) throw new Error(`model endpoint answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== "string") throw new Error("model endpoint returned no message content");
      return content;
    },
  };
}

export function modelFromEnv(env: NodeJS.ProcessEnv = process.env): Model {
  const { MONK_LLM_BASE_URL: baseUrl, MONK_LLM_MODEL: model, MONK_LLM_API_KEY: apiKey, MONK_LLM_EXTRA_BODY: extra } = env;
  if (!baseUrl || !model) {
    throw new Error("set MONK_LLM_BASE_URL and MONK_LLM_MODEL (any OpenAI-compatible endpoint), see .env.example");
  }
  let extraBody: Record<string, unknown> | undefined;
  try {
    extraBody = extra ? (JSON.parse(extra) as Record<string, unknown>) : undefined;
  } catch {
    throw new Error("MONK_LLM_EXTRA_BODY must be a JSON object");
  }
  return openAiCompatible({ baseUrl, model, apiKey, extraBody });
}
