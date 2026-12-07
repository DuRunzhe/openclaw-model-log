import { asCount, isPlainObject, roundNumber } from "./util.js";

/**
 * Canonical order and labels for context composition. Token counts here are
 * estimates derived from character counts and then scaled to the provider's
 * reported prompt tokens, so the components always add up to a real total.
 */
export const CONTEXT_COMPONENTS = [
  { id: "system", label: "System prompt" },
  { id: "tools", label: "Tool schemas" },
  { id: "history.user", label: "History · user" },
  { id: "history.assistant", label: "History · assistant" },
  { id: "history.toolCalls", label: "History · tool calls" },
  { id: "history.toolResults", label: "History · tool results" },
  { id: "history.runtime", label: "Runtime context" },
  { id: "history.other", label: "History · other" },
  { id: "prompt", label: "Current prompt" },
  { id: "images", label: "Images" },
];

const COMPONENT_LABELS = new Map(CONTEXT_COMPONENTS.map((component) => [component.id, component.label]));
const IMAGE_TYPES = new Set(["image", "image_url", "input_image", "input_image_url", "image-url", "img"]);
const TOOL_CALL_TYPES = new Set(["toolcall", "tool_call", "tooluse", "tool_use", "functioncall", "function_call"]);
const TOOL_RESULT_ROLES = new Set(["toolresult", "tool_result", "tool", "function", "function_result"]);
const USER_ROLES = new Set(["user", "human"]);
const ASSISTANT_ROLES = new Set(["assistant", "model", "ai"]);

export function componentLabel(id) {
  return COMPONENT_LABELS.get(id) ?? id;
}

function isImageBlock(value) {
  if (!isPlainObject(value)) return false;
  const type = typeof value.type === "string" ? value.type.toLowerCase() : "";
  if (IMAGE_TYPES.has(type)) return true;
  if (value.image_url !== undefined && type !== "image_url") return true;
  return false;
}

function isToolCallBlock(value) {
  if (!isPlainObject(value) || typeof value.type !== "string") return false;
  return TOOL_CALL_TYPES.has(value.type.toLowerCase());
}

function measureValue(value, state) {
  if (value === null || value === undefined) return;
  if (typeof value === "string") {
    state.chars += value.length;
    return;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    state.chars += String(value).length;
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) measureValue(item, state);
    return;
  }
  if (!isPlainObject(value)) return;
  if (isImageBlock(value)) {
    // Base64 payloads are not text tokens; count the block, not its bytes.
    state.images += 1;
    state.chars += 16;
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    state.chars += key.length;
    measureValue(nested, state);
  }
}

function emptyBucket() {
  return { chars: 0, messages: 0, images: 0 };
}

function roleBucket(message) {
  const raw = message?.role ?? message?.type ?? "";
  const role = String(raw).toLowerCase();
  if (TOOL_RESULT_ROLES.has(role)) return "history.toolResults";
  if (role === "custom") return "history.runtime";
  if (ASSISTANT_ROLES.has(role)) return "assistant";
  if (USER_ROLES.has(role)) return "user";
  return "history.other";
}

/**
 * Split history into user / assistant text / assistant tool calls / tool results.
 * Only sizes are retained: message content never leaves this function.
 */
export function summarizeHistory(messages) {
  const buckets = {
    user: emptyBucket(),
    assistant: emptyBucket(),
    toolCalls: emptyBucket(),
    toolResults: emptyBucket(),
    runtime: emptyBucket(),
    other: emptyBucket(),
  };
  if (!Array.isArray(messages)) return buckets;

  for (const message of messages) {
    if (!isPlainObject(message)) continue;
    const role = roleBucket(message);
    const content = message.content;

    if (role === "user" || role === "assistant") {
      const state = { chars: 0, images: 0 };
      const { content: _ignored, ...meta } = message;
      measureValue(meta, state);
      const bucket = role === "user" ? buckets.user : buckets.assistant;
      bucket.messages += 1;
      bucket.chars += state.chars;
      bucket.images += state.images;

      if (Array.isArray(content)) {
        for (const block of content) {
          const blockState = { chars: 0, images: 0 };
          measureValue(block, blockState);
          if (role === "assistant" && isToolCallBlock(block)) {
            buckets.toolCalls.chars += blockState.chars;
            buckets.toolCalls.images += blockState.images;
          } else if (blockState.images > 0 && blockState.chars <= 32) {
            bucket.images += blockState.images;
          } else {
            bucket.chars += blockState.chars;
            bucket.images += blockState.images;
          }
        }
      } else if (content !== undefined) {
        const contentState = { chars: 0, images: 0 };
        measureValue(content, contentState);
        bucket.chars += contentState.chars;
        bucket.images += contentState.images;
      }
      continue;
    }

    const state = { chars: 0, images: 0 };
    measureValue(message, state);
    const bucket =
      role === "history.toolResults"
        ? buckets.toolResults
        : role === "history.runtime"
          ? buckets.runtime
          : buckets.other;
    bucket.messages += 1;
    bucket.chars += state.chars;
    bucket.images += state.images;
  }

  return buckets;
}

function component(id, chars, extra = {}) {
  return { id, label: componentLabel(id), chars: Math.round(chars), ...extra };
}

/** Build a content-free size summary from an `llm_input` hook event. */
export function summarizeLlmInput(event, { charsPerToken = 4 } = {}) {
  const systemPrompt = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
  const prompt = typeof event?.prompt === "string" ? event.prompt : "";
  const history = summarizeHistory(event?.historyMessages);
  const tools = { chars: 0, count: 0 };
  if (Array.isArray(event?.tools)) {
    const toolState = { chars: 0, images: 0 };
    measureValue(event.tools, toolState);
    tools.chars = toolState.chars;
    tools.count = event.tools.length;
  }

  const promptImages = asCount(event?.imagesCount) ?? 0;
  const images = Math.round(
    history.user.images +
      history.assistant.images +
      history.toolResults.images +
      history.runtime.images +
      history.other.images +
      promptImages,
  );

  const components = [
    component("system", systemPrompt.length),
    component("tools", tools.chars, { count: tools.count }),
    component("history.user", history.user.chars, { count: history.user.messages }),
    component("history.assistant", history.assistant.chars, { count: history.assistant.messages }),
    component("history.toolCalls", history.toolCalls.chars),
    component("history.toolResults", history.toolResults.chars, { count: history.toolResults.messages }),
    component("history.runtime", history.runtime.chars, { count: history.runtime.messages }),
    component("history.other", history.other.chars, { count: history.other.messages }),
    component("prompt", prompt.length),
    component("images", 0, { count: images }),
  ];

  const totalChars = components.reduce((sum, entry) => sum + entry.chars, 0);
  return {
    charsPerToken: Number.isFinite(charsPerToken) && charsPerToken > 0 ? charsPerToken : 4,
    totalChars,
    messageCount: Array.isArray(event?.historyMessages) ? event.historyMessages.length : 0,
    toolCount: tools.count,
    images,
    components: components.map((entry) => ({
      ...entry,
      estimatedTokens: roundNumber(entry.chars / (Number.isFinite(charsPerToken) && charsPerToken > 0 ? charsPerToken : 4), 2),
    })),
  };
}

function distributeTokenTotals(estimated, actualTotal) {
  if (!Number.isFinite(actualTotal) || actualTotal <= 0) {
    return estimated.map((value) => Math.round(value));
  }
  const sum = estimated.reduce((total, value) => total + value, 0);
  if (sum <= 0) return estimated.map(() => 0);

  const raw = estimated.map((value) => (value / sum) * actualTotal);
  const floors = raw.map((value) => Math.floor(value));
  let remainder = Math.round(actualTotal) - floors.reduce((total, value) => total + value, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction);
  for (let i = 0; remainder > 0 && order.length > 0; i += 1, remainder -= 1) {
    floors[order[i % order.length].index] += 1;
  }
  return floors;
}

/**
 * Scale estimated per-component tokens to the provider's reported prompt
 * tokens. The provider only reports a request-level total, so this keeps the
 * composition honest: components add up to real usage instead of inventing a
 * second total.
 */
export function buildContextBreakdown(summary, actualPromptTokens) {
  if (!summary || !Array.isArray(summary.components)) return null;
  const actual =
    Number.isFinite(actualPromptTokens) && actualPromptTokens > 0 ? Math.round(actualPromptTokens) : null;
  const estimated = summary.components.map((entry) => entry.estimatedTokens ?? entry.chars / summary.charsPerToken);
  const estimatedTotal = estimated.reduce((total, value) => total + value, 0);
  const tokens = distributeTokenTotals(estimated, actual);
  const tokenTotal = tokens.reduce((total, value) => total + value, 0);

  return {
    source: "llm_input",
    attribution: actual ? "proportional" : "estimated",
    charsPerToken: summary.charsPerToken,
    actualPromptTokens: actual,
    estimatedPromptTokens: Math.round(estimatedTotal),
    totalChars: summary.totalChars,
    messageCount: summary.messageCount,
    toolCount: summary.toolCount,
    images: summary.images,
    components: summary.components.map((entry, index) => ({
      id: entry.id,
      label: entry.label,
      chars: entry.chars,
      count: entry.count ?? 0,
      estimatedTokens: entry.estimatedTokens ?? 0,
      tokens: tokens[index] ?? 0,
      share: tokenTotal > 0 ? roundNumber((tokens[index] ?? 0) / tokenTotal, 6) : null,
    })),
  };
}

/**
 * Aggregate context composition across turns. Used by session reports and the
 * summary header.
 */
export function aggregateContext(turns) {
  const byId = new Map();
  let turnsWithContext = 0;
  let images = 0;
  let chars = 0;

  for (const turn of turns) {
    const breakdown = turn?.contextBreakdown;
    if (!breakdown || !Array.isArray(breakdown.components)) continue;
    turnsWithContext += 1;
    images += asCount(breakdown.images) ?? 0;
    chars += asCount(breakdown.totalChars) ?? 0;
    for (const entry of breakdown.components) {
      if (!entry || typeof entry.id !== "string") continue;
      const current = byId.get(entry.id) ?? {
        id: entry.id,
        label: entry.label ?? componentLabel(entry.id),
        tokens: 0,
        chars: 0,
        count: 0,
        estimatedTokens: 0,
      };
      current.tokens += asCount(entry.tokens) ?? 0;
      current.chars += asCount(entry.chars) ?? 0;
      current.count += asCount(entry.count) ?? 0;
      current.estimatedTokens += asCount(entry.estimatedTokens) ?? 0;
      byId.set(entry.id, current);
    }
  }

  const tokens = [...byId.values()].reduce((total, entry) => total + entry.tokens, 0);
  const order = new Map(CONTEXT_COMPONENTS.map((entry, index) => [entry.id, index]));
  const components = [...byId.values()]
    .sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99))
    .map((entry) => ({ ...entry, share: tokens > 0 ? roundNumber(entry.tokens / tokens, 6) : null }));

  return { turnsWithContext, tokens, chars, images, components };
}
