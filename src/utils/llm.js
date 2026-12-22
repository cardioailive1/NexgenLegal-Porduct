'use strict';
/**
 * Text generation provider.
 *  1. NexGen Console API (default): NEXGEN_API_KEY (nxr_sk_...) + NEXGEN_BASE_URL
 *     POST {base}/v1/console/chat/completions  (one complete JSON reply, no upstream streaming)
 *  2. Anthropic (fallback): used only when no NexGen key is set and ANTHROPIC_API_KEY exists.
 * Callers get the same thing either way: an async generator of text pieces.
 */
const { logger } = require('./logger');

const clean = (u) => String(u || '').trim().replace(/\/+$/, '');
const cfg = () => ({
  base:  clean(process.env.NEXGEN_BASE_URL) || 'https://www.nexgenaiconsole.com',
  key:   String(process.env.NEXGEN_API_KEY || '').trim(),
  model: process.env.NEXGEN_MODEL || 'nexgen-pro-v1',
  maxTokens: parseInt(process.env.NEXGEN_MAX_TOKENS || '8000', 10),
  timeoutMs: parseInt(process.env.NEXGEN_TIMEOUT_MS || '240000', 10),
});

function provider() {
  if (cfg().key) return 'nexgen';
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  return null;
}

class LlmError extends Error {
  constructor(message, { status = 500, upstream = '' } = {}) { super(message); this.status = status; this.upstream = upstream; }
}

async function nexgenComplete({ system, user }) {
  const c = cfg();
  const res = await fetch(`${c.base}/v1/console/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(c.timeoutMs),
    headers: { 'content-type': 'application/json', 'x-api-key': c.key },
    body: JSON.stringify({ model: c.model, max_tokens: c.maxTokens, system, messages: [{ role: 'user', content: user }] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = typeof data.error === 'string' ? data.error : data.error?.message || `HTTP ${res.status}`;
    throw new LlmError(detail, { status: res.status, upstream: detail });
  }
  const text = (Array.isArray(data.content) ? data.content.filter((b) => b.type === 'text').map((b) => b.text).join('') : '')
    || data.choices?.[0]?.message?.content || '';
  if (!String(text).trim()) throw new LlmError('Empty reply from model', { status: 502 });
  return String(text);
}

/** Yields text in small pieces so the browser can render it progressively. */
async function* chunkText(text, size = 48) {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}

async function* generate({ system, user }) {
  const p = provider();
  if (!p) throw new LlmError('No AI provider configured (set NEXGEN_API_KEY).', { status: 503 });
  if (p === 'nexgen') {
    yield* chunkText(await nexgenComplete({ system, user }));
    return;
  }
  const Anthropic = require('@anthropic-ai/sdk');
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const stream = await anthropic.messages.stream({
    model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6', max_tokens: 16000, system,
    messages: [{ role: 'user', content: user }],
  });
  for await (const chunk of stream) if (chunk.type === 'content_block_delta' && chunk.delta?.text) yield chunk.delta.text;
}

/** True for errors that mean "capacity / credits / plan", which customers should see as a friendly busy message. */
const isCapacityError = (e) => [402, 403, 429, 503, 504].includes(e?.status) || /credit|quota|rate|timeout|aborted/i.test(e?.message || '');

module.exports = { generate, provider, LlmError, isCapacityError, logger };
