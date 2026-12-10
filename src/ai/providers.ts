// One call shape for both providers: a system prompt, a user prompt and a
// JSON schema in; the parsed JSON object out.
//
// Anthropic: Messages API (beta surface, for server-side `fallbacks`),
// streamed and collected with finalMessage(), structured output through
// `output_config.format`, depth through `output_config.effort`. Current
// Opus models always think, so `thinking` is left out.
// OpenAI: Responses API with a strict `json_schema` text format and
// `reasoning.effort`.
//
// Both SDKs run in the webview (`dangerouslyAllowBrowser`): the key is the
// user's own and never leaves their device except to the provider. In the
// Tauri app their requests go through the Rust HTTP plugin.

import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { AISettings, ProviderId } from "../settings/settings";
import { getFetch } from "../platform/http";

export interface JSONRequest {
  name: string;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  maxTokens: number;
  signal?: AbortSignal;
}

export class AIError extends Error {
  constructor(message: string, readonly kind: "auth" | "refusal" | "truncated" | "parse" | "network" | "aborted" | "other" = "other") {
    super(message);
  }
}

export interface ModelOption { id: string; label: string }

export const ANTHROPIC_MODELS: ModelOption[] = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2" },
];

export const OPENAI_MODELS: ModelOption[] = [
  { id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
  { id: "gpt-6-luna", label: "GPT-6 Luna" },
];

export function providerLabel(p: ProviderId): string {
  return p === "anthropic" ? "Anthropic" : "OpenAI";
}

export function hasKey(ai: AISettings): boolean {
  return !!(ai.provider === "anthropic" ? ai.anthropicKey : ai.openaiKey).trim();
}

export function modelOf(ai: AISettings): string {
  return (ai.provider === "anthropic" ? ai.anthropicModel : ai.openaiModel).trim();
}

/** Request options a model has rejected once; not sent to it again. */
const unsupported = new Map<string, Set<string>>();
function rejects(model: string, opt: string): boolean {
  return unsupported.get(model)?.has(opt) ?? false;
}
function markRejected(model: string, opt: string): void {
  (unsupported.get(model) ?? unsupported.set(model, new Set()).get(model)!).add(opt);
}

export async function completeJSON(ai: AISettings, req: JSONRequest): Promise<unknown> {
  if (!hasKey(ai)) throw new AIError(`Add your ${providerLabel(ai.provider)} API key in Settings → AI.`, "auth");
  const text = ai.provider === "anthropic" ? await anthropic(ai, req) : await openai(ai, req);
  try {
    return JSON.parse(text);
  } catch {
    // Structured output should make this unreachable; salvage a fenced or
    // padded object if it happens anyway.
    const m = /\{[\s\S]*\}/.exec(text);
    if (m) {
      try { return JSON.parse(m[0]); } catch { /* fall through */ }
    }
    throw new AIError("The model's answer wasn't valid JSON.", "parse");
  }
}

// ---------- Anthropic ----------

async function anthropic(ai: AISettings, req: JSONRequest): Promise<string> {
  const model = ai.anthropicModel.trim() || "claude-opus-5-5";
  const client = new Anthropic({
    apiKey: ai.anthropicKey.trim(),
    dangerouslyAllowBrowser: true,
    fetch: (await getFetch()) as never,
    maxRetries: 2,
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    const useFallbacks = !rejects(model, "fallbacks");
    const useEffort = !rejects(model, "effort");
    try {
      const stream = client.beta.messages.stream({
        model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: [{ role: "user", content: req.user }],
        output_config: {
          ...(useEffort ? { effort: ai.effort } : {}),
          format: { type: "json_schema", schema: req.schema },
        },
        ...(useFallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      }, { signal: req.signal });
      const msg = await stream.finalMessage();
      if (msg.stop_reason === "refusal") {
        throw new AIError("The model declined this request. Try rephrasing it, or another model.", "refusal");
      }
      const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      if (msg.stop_reason === "max_tokens") {
        throw new AIError("The answer was cut off before it finished. Try a smaller graph or lower effort.", "truncated");
      }
      if (!text.trim()) throw new AIError("The model returned an empty answer.", "other");
      return text;
    } catch (e) {
      const retryWithout = rejectedOption(e, ["fallbacks", "fallback", "effort"]);
      if (retryWithout && !(retryWithout === "effort" ? !useEffort : !useFallbacks)) {
        markRejected(model, retryWithout === "effort" ? "effort" : "fallbacks");
        continue;
      }
      throw toAIError(e);
    }
  }
  throw new AIError("The request kept failing.", "other");
}

// ---------- OpenAI ----------

async function openai(ai: AISettings, req: JSONRequest): Promise<string> {
  const model = ai.openaiModel.trim() || "gpt-6.2-astra";
  const client = new OpenAI({
    apiKey: ai.openaiKey.trim(),
    dangerouslyAllowBrowser: true,
    fetch: (await getFetch()) as never,
    maxRetries: 2,
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const useReasoning = !rejects(model, "reasoning");
    try {
      const res = await client.responses.create({
        model,
        instructions: req.system,
        input: req.user,
        max_output_tokens: req.maxTokens,
        text: { format: { type: "json_schema", name: req.name, schema: req.schema, strict: true } },
        ...(useReasoning ? { reasoning: { effort: ai.effort } } : {}),
      }, { signal: req.signal });
      for (const item of res.output ?? []) {
        if (item.type !== "message") continue;
        for (const c of item.content) {
          if (c.type === "refusal") throw new AIError(`The model declined: ${c.refusal}`, "refusal");
        }
      }
      if (res.status === "incomplete") {
        throw new AIError("The answer was cut off before it finished. Try a smaller graph or lower effort.", "truncated");
      }
      const text = res.output_text ?? "";
      if (!text.trim()) throw new AIError("The model returned an empty answer.", "other");
      return text;
    } catch (e) {
      if (useReasoning && rejectedOption(e, ["reasoning"])) {
        markRejected(model, "reasoning");
        continue;
      }
      throw toAIError(e);
    }
  }
  throw new AIError("The request kept failing.", "other");
}

// ---------- plain text, streamed (follow-up chat) ----------

export interface ChatTurn { role: "user" | "assistant"; text: string }

export interface TextRequest {
  system: string;
  messages: ChatTurn[];
  maxTokens: number;
  signal?: AbortSignal;
  /** Called with the whole answer so far as it arrives. */
  onText?: (soFar: string) => void;
}

export async function streamText(ai: AISettings, req: TextRequest): Promise<string> {
  if (!hasKey(ai)) throw new AIError(`Add your ${providerLabel(ai.provider)} API key in Settings → AI.`, "auth");
  return ai.provider === "anthropic" ? anthropicText(ai, req) : openaiText(ai, req);
}

async function anthropicText(ai: AISettings, req: TextRequest): Promise<string> {
  const model = ai.anthropicModel.trim() || "claude-opus-5-5";
  const client = new Anthropic({
    apiKey: ai.anthropicKey.trim(),
    dangerouslyAllowBrowser: true,
    fetch: (await getFetch()) as never,
    maxRetries: 2,
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    const useFallbacks = !rejects(model, "fallbacks");
    const useEffort = !rejects(model, "effort");
    let soFar = "";
    try {
      const stream = client.beta.messages.stream({
        model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: req.messages.map((m) => ({ role: m.role, content: m.text })),
        ...(useEffort ? { output_config: { effort: ai.effort } } : {}),
        ...(useFallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      }, { signal: req.signal });
      stream.on("text", (delta) => {
        soFar += delta;
        req.onText?.(soFar);
      });
      const msg = await stream.finalMessage();
      if (msg.stop_reason === "refusal") throw new AIError("The model declined to answer. Try rephrasing the question.", "refusal");
      const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      if (!text.trim()) throw new AIError("The model returned an empty answer.", "other");
      return msg.stop_reason === "max_tokens" ? `${text.trimEnd()} …` : text;
    } catch (e) {
      const retryWithout = rejectedOption(e, ["fallbacks", "fallback", "effort"]);
      if (!soFar && retryWithout && !(retryWithout === "effort" ? !useEffort : !useFallbacks)) {
        markRejected(model, retryWithout === "effort" ? "effort" : "fallbacks");
        continue;
      }
      throw toAIError(e);
    }
  }
  throw new AIError("The request kept failing.", "other");
}

async function openaiText(ai: AISettings, req: TextRequest): Promise<string> {
  const model = ai.openaiModel.trim() || "gpt-6.2-astra";
  const client = new OpenAI({
    apiKey: ai.openaiKey.trim(),
    dangerouslyAllowBrowser: true,
    fetch: (await getFetch()) as never,
    maxRetries: 2,
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const useReasoning = !rejects(model, "reasoning");
    let soFar = "";
    try {
      const stream = await client.responses.create({
        model,
        instructions: req.system,
        input: req.messages.map((m) => ({ role: m.role, content: m.text })),
        max_output_tokens: req.maxTokens,
        stream: true,
        ...(useReasoning ? { reasoning: { effort: ai.effort } } : {}),
      }, { signal: req.signal });
      let incomplete = false;
      for await (const ev of stream) {
        if (ev.type === "response.output_text.delta") {
          soFar += ev.delta;
          req.onText?.(soFar);
        } else if (ev.type === "response.refusal.delta") {
          throw new AIError("The model declined to answer. Try rephrasing the question.", "refusal");
        } else if (ev.type === "response.incomplete") {
          incomplete = true;
        } else if (ev.type === "response.failed" || ev.type === "error") {
          throw new AIError("The provider reported an error. Try again shortly.", "other");
        }
      }
      if (!soFar.trim()) throw new AIError("The model returned an empty answer.", "other");
      return incomplete ? `${soFar.trimEnd()} …` : soFar;
    } catch (e) {
      if (!soFar && useReasoning && rejectedOption(e, ["reasoning"])) {
        markRejected(model, "reasoning");
        continue;
      }
      throw toAIError(e);
    }
  }
  throw new AIError("The request kept failing.", "other");
}

// ---------- errors ----------

function status(e: unknown): number | undefined {
  const s = (e as { status?: unknown })?.status;
  return typeof s === "number" ? s : undefined;
}

/** For a 400 that names one of `opts`, the option it named. */
function rejectedOption(e: unknown, opts: string[]): string | null {
  if (status(e) !== 400) return null;
  const msg = String((e as Error)?.message ?? "").toLowerCase();
  return opts.find((o) => msg.includes(o)) ?? null;
}

export function toAIError(e: unknown): AIError {
  if (e instanceof AIError) return e;
  const name = (e as Error)?.name ?? "";
  if (name === "AbortError" || name === "APIUserAbortError") return new AIError("Cancelled.", "aborted");
  const s = status(e);
  const raw = String((e as Error)?.message ?? e);
  if (s === 401 || s === 403) return new AIError("The API key was rejected. Check it in Settings → AI.", "auth");
  if (s === 404) return new AIError(`The model wasn't found (${raw.slice(0, 160)}). Pick another in Settings → AI.`, "other");
  if (s === 429) return new AIError("Rate limited by the provider. Wait a moment and try again.", "network");
  if (s && s >= 500) return new AIError("The provider had a server error. Try again shortly.", "network");
  if (!s && /fetch|network|load failed|connection/i.test(raw)) {
    return new AIError("Couldn't reach the provider. Check your connection.", "network");
  }
  return new AIError(raw.slice(0, 300) || "Something went wrong.", "other");
}
