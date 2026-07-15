import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { ChatOpenAI } from "@langchain/openai";

// Free-tier Gemini chat models, most capable generation first, falling back to
// lighter/older variants when a model's RPM/RPD quota is exhausted (429).
//   gemini-3.5-flash        5 RPM  / 250K TPM /  20 RPD
//   gemini-3.1-flash-lite  15 RPM  / 250K TPM / 500 RPD
//   gemini-3-flash-preview  5 RPM  / 250K TPM /  20 RPD  (no GA "gemini-3-flash" id exists — the bare id 404s)
//   gemini-2.5-flash        5 RPM  / 250K TPM /  20 RPD
//   gemini-2.5-flash-lite  10 RPM  / 250K TPM /  20 RPD
export const MODEL_CHAIN = (process.env.LLM_MODEL_CHAIN ?? process.env.LLM_MODEL ?? [
  "gemini-3.5-flash",
  "gemini-3.1-flash-lite",
  "gemini-3-flash-preview",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
].join(",")).split(",").map((m) => m.trim()).filter(Boolean);

export function isQuotaError(err) {
  const msg = String(err?.message ?? err);
  // 429/503 cover Gemini rate-limit/overload. 402 covers DeepSeek's
  // "Insufficient Balance" response (api.deepseek.com) — not a quota in the
  // RPD sense, but the same practical condition: this key cannot serve any
  // more requests right now, so callers should stop and resume later rather
  // than treating it as a one-off error and burning through the rest of the
  // scenario list logging the same failure on every call.
  return /\b429\b/.test(msg) || /\b503\b/.test(msg) || /\b402\b/.test(msg);
}

// Each key has its own RPD/RPM quota, so listing a second key here lets
// callers retry the same model on
// a fresh quota before falling back to a weaker model — doubling effective
// daily capacity per model instead of burning through the model chain early.
export const API_KEYS = [process.env.GOOGLE_API_KEY, process.env.GOOGLE_API_KEY_SECONDARY]
  .filter(Boolean);

// DeepSeek models (usable as a cross-family LLM judge in the test suites)
// are routed through ChatOpenAI against DeepSeek's OpenAI-compatible
// endpoint rather than the dedicated @langchain/deepseek package, which
// requires @langchain/core ^1.0.0 and conflicts with this project's pinned
// 0.3.x core (via @langchain/google-genai / @langchain/community / langchain).
export function isDeepSeekModel(model) {
  return model.startsWith("deepseek-");
}

const DEEPSEEK_BASE_URL = "https://api.deepseek.com";

// Groq-hosted open-weight models (an open-weight comparison option)
// are routed through ChatOpenAI against Groq's
// OpenAI-compatible endpoint, same mechanism as DeepSeek above. Model names
// are prefixed "groq/" in config (e.g. "groq/llama-3.1-8b-instant") purely to
// disambiguate from any other provider's bare model IDs — the prefix is
// stripped before the actual API call, since Groq's own IDs have no prefix.
export function isGroqModel(model) {
  return model.startsWith("groq/");
}

const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

// DeepSeek has exactly one key (DEEPSEEK_API_KEY) with no secondary-quota
// concept, unlike the Gemini API_KEYS above — so callers that fan a model
// chain out across multiple keys should only attempt a DeepSeek model once.
// Same for Groq (GROQ_API_KEY).
export function apiKeysForModel(model) {
  if (isDeepSeekModel(model) || isGroqModel(model)) return [undefined];
  return API_KEYS.length ? API_KEYS : [undefined];
}

const chatModels = new Map();

export function getChatModel(model, opts = {}) {
  const { apiKey, ...rest } = opts;
  const key = `${model}:${rest.temperature ?? ""}:${apiKey ?? "default"}`;
  if (!chatModels.has(key)) {
    const instance = isDeepSeekModel(model)
      ? new ChatOpenAI({
          model, ...rest,
          apiKey: process.env.DEEPSEEK_API_KEY,
          configuration: { baseURL: DEEPSEEK_BASE_URL },
        })
      : isGroqModel(model)
      ? new ChatOpenAI({
          model: model.slice("groq/".length), ...rest,
          apiKey: process.env.GROQ_API_KEY,
          configuration: { baseURL: GROQ_BASE_URL },
        })
      : new ChatGoogleGenerativeAI({ model, ...rest, ...(apiKey ? { apiKey } : {}) });
    chatModels.set(key, instance);
  }
  return chatModels.get(key);
}

// Runs a non-streaming LLM call, trying each model in MODEL_CHAIN in turn.
// onUsage(model, usage_metadata) is called when the successful call returns token counts.
export async function withModelFallback(invokeForModel, label = "llm", onUsage) {
  for (let i = 0; i < MODEL_CHAIN.length; i++) {
    const model = MODEL_CHAIN[i];
    try {
      const result = await invokeForModel(model);
      if (result?.usage_metadata) onUsage?.(model, result.usage_metadata);
      return result;
    } catch (err) {
      const isLast = i === MODEL_CHAIN.length - 1;
      if (isLast || !isQuotaError(err)) throw err;
      console.log(`  [fallback] ${label} — ${model} quota exhausted, switching to ${MODEL_CHAIN[i + 1]}`);
    }
  }
}

// Extract the text content from a streamed chunk (string or AIMessageChunk).
function extractText(chunk) {
  if (typeof chunk === "string") return chunk;
  if (typeof chunk?.content === "string") return chunk.content;
  if (Array.isArray(chunk?.content)) {
    return chunk.content.map((c) => (typeof c === "string" ? c : (c?.text ?? ""))).join("");
  }
  return "";
}

// Streams a chain's response, trying each model in turn.
// The chain should NOT include StringOutputParser — raw AIMessageChunks are expected so
// that usage_metadata can be captured from the final chunk.
// Fallback only kicks in if a model fails before yielding its first chunk.
// Callbacks:
//   onModel(model)               — called when the first model chunk arrives
//   onUsage(usage_metadata)      — called at stream end if usage data is available
//   onFirstChunk()               — called on the very first text chunk (for latency tracking)
export async function* streamWithFallback(getChain, params, label = "stream", onModel, onUsage, onFirstChunk) {
  for (let i = 0; i < MODEL_CHAIN.length; i++) {
    const model = MODEL_CHAIN[i];
    try {
      const iterator = (await getChain(model).stream(params))[Symbol.asyncIterator]();
      const first = await iterator.next();
      onModel?.(model);

      let firstTextSent = false;
      let lastUsage = null;

      if (!first.done && first.value != null) {
        const text = extractText(first.value);
        if (text) {
          if (!firstTextSent) { onFirstChunk?.(); firstTextSent = true; }
          yield text;
        }
        if (first.value?.usage_metadata) lastUsage = first.value.usage_metadata;
      }

      while (true) {
        const { value, done } = await iterator.next();
        if (done) break;
        const text = extractText(value);
        if (text) {
          if (!firstTextSent) { onFirstChunk?.(); firstTextSent = true; }
          yield text;
        }
        if (value?.usage_metadata) lastUsage = value.usage_metadata;
      }

      if (lastUsage) onUsage?.(lastUsage);
      return;
    } catch (err) {
      const isLast = i === MODEL_CHAIN.length - 1;
      if (isLast || !isQuotaError(err)) throw err;
      console.log(`  [fallback] ${label} — ${model} quota exhausted, switching to ${MODEL_CHAIN[i + 1]}`);
    }
  }
}
