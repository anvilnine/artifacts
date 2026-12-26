// Where artifacts answer. By default that is the dashboard's own address. With CONTENT_URL set,
// artifacts get an address of their own, so script in an uploaded page has a different origin from
// the dashboard and never sees its session cookie.

const webOrigin = (value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
};

export function createOrigins({ baseUrl, contentUrl }) {
  if (!contentUrl) return { artifactBase: baseUrl, split: false, isContentHost: () => false };
  const content = webOrigin(contentUrl);
  if (!content) throw new Error(`CONTENT_URL must be an http or https address, got "${contentUrl}"`);
  if (content.host === webOrigin(baseUrl)?.host) throw new Error('CONTENT_URL must use a different host than BASE_URL');
  return {
    artifactBase: content.origin,
    split: true,
    isContentHost: (req) => (req.headers.host || '').toLowerCase() === content.host,
  };
}

// What the artifact address answers: artifacts, unlocking one, feedback
// on a pinned draft, and the few files their pages load.
const CONTENT_PATHS = /^\/(?:a\/|fonts\/|viewer-assets\/|(?:favicon\.ico|dropkiln\.svg|robots\.txt)$)/;
export const servedOnContentHost = (req) =>
  CONTENT_PATHS.test(req.path) &&
  (['GET', 'HEAD'].includes(req.method) || (req.method === 'POST' && /^\/a\/(?:[^/]+\/unlock|_pins\/[^/]+\/[^/]+\/feedback)$/.test(req.path)));
