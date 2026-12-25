// The dashboard also runs these two functions, so keep them independent of server code.
export function foldText(s) {
  // Sigma has a second lower-case form at the end of a word, and a dotted capital I leaves its dot behind.
  return typeof s !== 'string' ? '' : s.normalize('NFC').toLowerCase()
    .replaceAll('ς', 'σ').replaceAll('i\u0307', 'i').trim().replace(/\s+/g, ' ');
}

export function searchArtifacts(items, query) {
  const text = foldText(query);
  const words = text.split(' ');
  const startsWord = (field, word) => {
    for (let i = field.indexOf(word); i >= 0; i = field.indexOf(word, i + 1)) {
      if (!/[\p{L}\p{M}\p{N}]$/u.test(field.slice(Math.max(0, i - 2), i))) return true;
    }
    return false;
  };
  const ranks = [[], [], [], []];
  for (const item of items) {
    const slug = foldText(item.slug);
    const title = foldText(item.title);
    if (text === slug || text === title) {
      ranks[0].push(item);
      continue;
    }
    const fields = [slug, title, foldText(item.project)];
    if (Array.isArray(item.tags)) fields.push(...item.tags.map(foldText));
    if (!words.every(word => fields.some(field => field.includes(word)))) continue;
    if (fields.some(field => field.startsWith(text))) ranks[1].push(item);
    else ranks[words.every(word => fields.some(field => startsWord(field, word))) ? 2 : 3].push(item);
  }
  return ranks.flatMap(rank => rank.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')));
}
