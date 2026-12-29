// Preserve the render cache's string-length limit. Only use spare UTF-8 bytes for gzip.
export function createMdCache(maxBytes) {
  const pages = new Map();
  const compressed = new Set();
  let renderUnits = 0;
  let bytes = 0;

  function discardGzip(page) {
    if (!compressed.delete(page)) return;
    page.detach?.();
    bytes -= page.gzipSize;
    page.gzipSize = 0;
    page.gzip = undefined;
  }

  function remove(page) {
    discardGzip(page);
    renderUnits -= page.html.length;
    bytes -= page.size;
    pages.delete(page.key);
  }

  function trim() {
    while (bytes > maxBytes && compressed.size) discardGzip(compressed.values().next().value);
    // Keep the newest render even when it alone exceeds the budget. Parsing blocks other readers.
    while (renderUnits > maxBytes && pages.size > 1) remove(pages.values().next().value);
  }

  function render(key, build) {
    const hit = pages.get(key);
    if (hit) {
      pages.delete(key);
      pages.set(key, hit);
      if (compressed.delete(hit)) compressed.add(hit);
      return hit;
    }
    const html = build();
    const page = { key, html, size: Buffer.byteLength(html), gzipSize: 0 };
    pages.set(key, page);
    renderUnits += html.length;
    bytes += page.size;
    trim();
    return page;
  }

  // Each visitor keeps their own stream and backpressure. Only one collects a copy.
  function capture(page, gzip) {
    if (bytes >= maxBytes || compressed.has(page) || pages.get(page.key) !== page) return;
    compressed.add(page);
    const chunks = [];
    function detach() {
      // A paused reader may outlive the cache entry. Leave the response stream alone.
      gzip.off('data', collect);
      gzip.off('end', finish);
      gzip.off('close', abort);
      chunks.length = 0;
      page.detach = undefined;
    }
    function collect(chunk) {
      if (page.size + page.gzipSize + chunk.length > maxBytes) return discardGzip(page);
      chunks.push(chunk);
      page.gzipSize += chunk.length;
      bytes += chunk.length;
      trim();
    }
    function finish() {
      page.gzip = Buffer.concat(chunks, page.gzipSize);
      detach();
    }
    function abort() { discardGzip(page); }
    page.detach = detach;
    gzip.once('end', finish);
    gzip.once('close', abort);
    gzip.on('data', collect);
  }

  // A slug or pin path cannot contain '|'.
  function drop(slug) {
    for (const page of pages.values()) {
      if (page.key.startsWith(slug + '|')) remove(page);
    }
  }

  return { render, capture, drop };
}
