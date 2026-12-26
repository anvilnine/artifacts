import { ApiError } from './errors.js';

const HOUR = 60 * 60 * 1000;
const DETAIL_FIELDS = ['version', 'page', 'browser', 'screen', 'lastError'];
const MAX_DETAIL_LENGTH = 300;

async function receiverError(response) {
  if (!response.body) return null;
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 4096) return null;
    chunks.push(chunk);
  }
  let error;
  try {
    ({ error } = JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {});
  } catch {
    return null;
  }
  return typeof error === 'string' && error.trim() && [...error].length <= 300 ? error : null;
}

export function httpUrl(value) {
  const raw = (value || '').trim();
  if (!/^https?:\/\/[^/\\?#\s]/i.test(raw) || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  return url.username || url.password ? null : url.href;
}

export function createFeedback(url, { send = fetch, now = Date.now } = {}) {
  const attempts = [];
  return async (input) => {
    if (!url) return { status: 404, error: 'This server has no feedback address.' };
    const { kind, text, details } = input ?? {};
    if (!['bug', 'idea', 'question'].includes(kind)) {
      throw new ApiError(400, 'Choose bug, idea, or question.');
    }
    if (typeof text !== 'string' || !text.trim() || [...text].length > 4000) {
      throw new ApiError(400, 'Enter 1 to 4,000 characters of feedback.');
    }
    const payload = { kind, text };
    if (details && typeof details === 'object' && !Array.isArray(details)) {
      const entries = DETAIL_FIELDS
        .filter((name) => Object.hasOwn(details, name) && typeof details[name] === 'string' && [...details[name]].length <= MAX_DETAIL_LENGTH)
        .map((name) => [name, details[name]]);
      if (entries.length) payload.details = Object.fromEntries(entries);
    }

    const stamp = now();
    while (attempts.length && attempts[0] <= stamp - HOUR) attempts.shift();
    if (attempts.length >= 10) {
      return {
        status: 429,
        error: 'You can send feedback 10 times an hour. Try again later.',
        retryAfter: Math.ceil((attempts[0] + HOUR - stamp) / 1000),
      };
    }
    attempts.push(stamp);

    const signal = AbortSignal.timeout(10_000);
    try {
      const response = await send(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal,
      });
      if (response.ok) {
        await response.body?.cancel();
        return { status: 202 };
      }
      const error = await receiverError(response);
      if (error) return { status: 502, error };
    } catch {
      if (signal.aborted) return { status: 504, error: 'The feedback service took too long. Try again.' };
    }
    return { status: 502, error: 'The feedback service could not accept your message. Try again.' };
  };
}
