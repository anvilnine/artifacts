// The dashboard also runs these two functions, so keep them independent of server code.
export function foldText(s) {
  // Sigma has a second lower-case form at the end of a word, and a dotted capital I leaves its dot behind.
  return typeof s !== 'string' ? '' : s.normalize('NFC').toLowerCase()
    .replaceAll('ς', 'σ').replaceAll('i\u0307', 'i').trim().replace(/\s+/g, ' ');
}

export function searchArtifacts(items, query) {
  // Tags are shown as "#draft" and kept without the sign.
  const text = foldText(query).replace(/(^| )#(?=\S)/g, '$1');
  const words = text.split(' ');
  const startsWord = (field, word) => {
    for (let i = field.indexOf(word); i >= 0; i = field.indexOf(word, i + 1)) {
      if (!/[\p{L}\p{M}\p{N}]$/u.test(field.slice(Math.max(0, i - 2), i))) return true;
    }
    return false;
  };
  const found = [];
  for (const item of items) {
    const slug = foldText(item.slug);
    const title = foldText(item.title);
    // The file name is the address with its ending: "report.pdf", or "site/" for a zipped site.
    const exact = text === slug || text === title || text === slug + (item.type === 'zip' ? '/' : '.' + (item.image?.kind || item.type));
    const places = [[title], [slug], [foldText(item.project), ...(Array.isArray(item.tags) ? item.tags.map(foldText) : [])]];
    if (!exact && !words.every(word => places.some(fields => fields.some(field => field.includes(word))))) continue;
    // How many words are found where. A word start counts before the middle of a word, and the
    // title before the file name, the file name before the project and tags.
    const hits = [0, 0, 0, 0, 0, 0];
    for (const word of words) {
      let at = places.findIndex(fields => fields.some(field => startsWord(field, word)));
      if (at < 0) at = places.length + places.findIndex(fields => fields.some(field => field.includes(word)));
      hits[at]++;
    }
    found.push({ item, order: [Number(exact), ...hits, Number(title.startsWith(text) || slug.startsWith(text))] });
  }
  const better = (a, b) => b.order.map((n, i) => n - a.order[i]).find(Boolean) || 0;
  return found.sort((a, b) => better(a, b) || (b.item.updatedAt || '').localeCompare(a.item.updatedAt || '')).map(f => f.item);
}
