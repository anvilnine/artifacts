// The dashboard also runs this function, so keep it independent of server code.
export function searchArtifacts(items, query) {
  const fold = (s) => typeof s === 'string' ? s.trim().normalize('NFC').toLowerCase() : '';
  const text = fold(query).replace(/\s+/g, ' ');
  const words = text.split(' ');
  const ranks = [[], [], [], []];
  for (const item of items) {
    const slug = fold(item.slug);
    const title = fold(item.title).replace(/\s+/g, ' ');
    if (text === slug || text === title) {
      ranks[0].push(item);
      continue;
    }
    const fields = [slug, title, fold(item.project)];
    if (Array.isArray(item.tags)) fields.push(...item.tags.map(fold));
    if (!words.every(word => fields.some(field => field.includes(word)))) continue;
    if (fields.some(field => field.startsWith(text))) {
      ranks[1].push(item);
      continue;
    }
    const parts = fields.flatMap(field => field.split(/[^\p{L}\p{M}\p{N}]+/u));
    const starts = words.every(word => parts.some(part => part.startsWith(word)));
    ranks[starts ? 2 : 3].push(item);
  }
  return ranks.flatMap(rank => rank.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
}
