// The rendered HTML and its gzip copy share one least-recently-used byte budget.
export function createMdCache(maxBytes) {
  const pages = new Map();
  let bytes = 0;

  function remove(page) {
    bytes -= page.size + page.gzipSize;
    page.chunks = null;
    pages.delete(page.key);
  }

  function trim() {
    while (bytes > maxBytes) remove(pages.values().next().value);
  }

  function render(key, build) {
    const hit = pages.get(key);
    if (hit) {
      pages.delete(key);
      pages.set(key, hit);
      return hit;
    }
    const html = build();
    const page = { key, html, size: Buffer.byteLength(html), gzipSize: 0 };
    if (page.size <= maxBytes) {
      pages.set(key, page);
      bytes += page.size;
      trim();
    }
    return page;
  }

  // Each visitor keeps their own stream and backpressure. Only one collects a copy.
  function capture(page, gzip) {
    if (page.chunks || page.gzip || pages.get(page.key) !== page) return;
    page.chunks = [];
    gzip.on('data', chunk => {
      if (!page.chunks) return;
      page.chunks.push(chunk);
      page.gzipSize += chunk.length;
      bytes += chunk.length;
      trim();
    });
    gzip.once('end', () => {
      if (!page.chunks) return;
      page.gzip = Buffer.concat(page.chunks, page.gzipSize);
      page.chunks = null;
    });
    gzip.once('close', () => {
      if (!page.chunks) return;
      bytes -= page.gzipSize;
      page.gzipSize = 0;
      page.chunks = null;
    });
  }

  // A slug or pin path cannot contain '|'.
  function drop(slug) {
    for (const page of pages.values()) {
      if (page.key.startsWith(slug + '|')) remove(page);
    }
  }

  return { render, capture, drop };
}
