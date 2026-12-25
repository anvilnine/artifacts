// A small S3 store in memory, so a test can run two servers on one bucket and hold back single calls.
import { createHash } from 'node:crypto';
import http from 'node:http';

const etag = (body) => `"${createHash('md5').update(body).digest('hex')}"`;

// `conditional`: 'kept' as on AWS and R2, 'ignored' as on Google, 'refused' as on Backblaze.
export async function startS3({ conditional = 'kept' } = {}) {
  const objects = new Map();
  const open = async () => {};
  let before = open;
  let drop;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, 'http://store');
    const key = decodeURIComponent(url.pathname).replace(/^\/bucket\/?/, '');
    // A server that was stopped sends nothing after the call that was held.
    if (await before({ method: req.method, key, copy: 'x-amz-copy-source' in req.headers }) === 'dropped') return res.destroy();
    if (url.searchParams.has('list-type')) {
      const prefix = url.searchParams.get('prefix');
      const found = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const xml = url.searchParams.get('delimiter')
        ? [...new Set(found.map((k) => `${k.slice(prefix.length).split('/')[0]}/`))]
          .map((p) => `<CommonPrefixes><Prefix>${prefix}${p}</Prefix></CommonPrefixes>`).join('')
        : found.map((k) => `<Contents><Key>${k}</Key><Size>${objects.get(k).length}</Size></Contents>`).join('');
      return res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${xml}</ListBucketResult>`);
    }
    if (req.method === 'PUT') {
      const from = req.headers['x-amz-copy-source'];
      const body = from ? objects.get(decodeURIComponent(from).replace('/bucket/', '')) : Buffer.concat(chunks);
      if (!body) return res.writeHead(404).end();
      const [fresh, match] = [req.headers['if-none-match'], req.headers['if-match']];
      if ((fresh || match) && conditional === 'refused') return res.writeHead(501).end();
      if ((fresh || match) && conditional === 'kept') {
        const there = objects.get(key);
        if (match && !there) return res.writeHead(404).end();
        if (fresh ? there : etag(there) !== match) return res.writeHead(412).end();
      }
      objects.set(key, body);
      return res.writeHead(200, { ETag: etag(body) }).end();
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      return res.writeHead(204).end();
    }
    const body = objects.get(key);
    if (!body) return res.writeHead(404).end();
    res.writeHead(200, { ETag: etag(body), 'Content-Length': body.length, 'Last-Modified': new Date().toUTCString() });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    objects,
    record: (slug) => JSON.parse(objects.get(`${slug}/meta.json`) ?? 'null'),
    // Throws away the call that is held, as when the server that sent it died.
    drop: () => drop(),
    // Stops the first call that matches until `go` is called. `reached` settles when it arrives.
    hold(match) {
      let go;
      drop = () => { go('dropped'); before = open; };
      const wait = new Promise((resolve) => { go = resolve; });
      const reached = new Promise((resolve) => {
        const earlier = before;
        let used = false;
        before = async (call) => {
          if (await earlier(call) === 'dropped') return 'dropped';
          if (used || !match(call)) return undefined;
          used = true;
          resolve();
          return wait;
        };
      });
      return { reached, go };
    },
    env: {
      STORAGE_BACKEND: 's3', S3_ENDPOINT: `http://127.0.0.1:${server.address().port}`, S3_BUCKET: 'bucket',
      S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test',
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
