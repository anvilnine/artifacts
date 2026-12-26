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
  const store = {};
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, 'http://store');
    const key = decodeURIComponent(url.pathname).replace(/^\/bucket\/?/, '');
    const body = Buffer.concat(chunks);
    // Carries out a write and answers the status.
    const write = () => {
      const from = req.headers['x-amz-copy-source'];
      const bytes = from ? objects.get(decodeURIComponent(from).replace('/bucket/', '')) : body;
      if (!bytes) return 404;
      const [fresh, match] = [req.headers['if-none-match'], req.headers['if-match']];
      if ((fresh || match) && conditional === 'refused') return 501;
      if ((fresh || match) && conditional === 'kept') {
        const there = objects.get(key);
        if (match && !there) return 404;
        if (fresh ? there : etag(there) !== match) return 412;
      }
      objects.set(key, bytes);
      return 200;
    };
    // The first write to a probe object says that the store is there. The guarded ones say what it can do.
    if (store.noProof && key.startsWith('_boot_probe/') && (req.headers['if-none-match'] || req.headers['if-match'])) return res.writeHead(503).end();
    const verdict = await before({ method: req.method, key, copy: 'x-amz-copy-source' in req.headers, write });
    // A server that was stopped sends nothing after the call that was held.
    if (verdict === 'dropped') return res.destroy();
    if (verdict) return res.writeHead(verdict).end();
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
      const status = write();
      return res.writeHead(status, status === 200 ? { ETag: etag(objects.get(key)) } : {}).end();
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      return res.writeHead(204).end();
    }
    const stored = objects.get(key);
    if (!stored) return res.writeHead(404).end();
    res.writeHead(200, { ETag: etag(stored), 'Content-Length': stored.length, 'Last-Modified': new Date().toUTCString() });
    res.end(req.method === 'HEAD' ? undefined : stored);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  Object.assign(store, {
    objects,
    record: (slug) => JSON.parse(objects.get(`${slug}/meta.json`) ?? 'null'),
    // Throws away the call that is held, as when the server that sent it died.
    drop: () => drop(),
    // Stops the first call that matches until `go` is called, with a status to answer it without
    // carrying it out. `reached` gives the call, and its `write` carries it out later.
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
          resolve(call);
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
  });
  return store;
}
