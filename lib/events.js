// Tells the address in EVENTS_URL that something happened here. An event says what kind it is, and nothing
// of the file, its link or the person behind it. Nobody waits for it: one post runs at a time, a failed one
// is tried once more a minute later, and then it is dropped.
const TIMEOUT_MS = 5_000;
const RETRY_MS = 60_000;
// Events that are waiting for their turn or for their second try. More than this are dropped.
const MOST_HELD = 100;

export function createEvents(url, { send = fetch, timeoutMs = TIMEOUT_MS, retryMs = RETRY_MS, log = console.warn, later = (work, ms) => setTimeout(work, ms).unref() } = {}) {
  const queue = [];
  let held = 0;
  let running = false;
  let full = false;

  async function post(body) {
    try {
      const response = await send(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        redirect: 'manual', // never followed, so what is sent only goes to the address that was set
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response.body?.cancel().catch(() => {});
      return response.ok;
    } catch {
      return false;
    }
  }

  async function run() {
    if (running) return;
    running = true;
    while (queue.length) {
      const event = queue.shift();
      if (await post(event.body)) held--;
      else if (!event.again) later(() => { queue.push({ ...event, again: true }); run(); }, retryMs);
      else {
        held--;
        // The address is not named: it can carry a secret.
        log('EVENTS_URL did not take an event after two tries, so the event was dropped.');
      }
      // Said again only after everything that waited is done, or a busy queue would say it for every post.
      if (!held) full = false;
    }
    running = false;
  }

  return (event) => {
    if (!url) return;
    if (held >= MOST_HELD) {
      if (!full) log('EVENTS_URL is not keeping up, so new events are dropped.');
      full = true;
      return;
    }
    held++;
    queue.push({ body: JSON.stringify(event) });
    run();
  };
}

// The words of a client never leave with it. A note without a choice has no decision.
export const answerEvent = ({ decision }) => ({ event: 'answer', ...(decision && { decision }) });
