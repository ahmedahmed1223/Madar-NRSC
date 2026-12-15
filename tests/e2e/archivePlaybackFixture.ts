import { createServer, request as forward } from 'node:http';

// Windows WebKit uses the native media stack, which cannot use a page.route
// byte stream. Keep it same-origin on loopback and serve real HTTP ranges.
export async function localPlaybackServer(base: string, video: Buffer, accepts: (path: string) => boolean, calls: URL[] = []) {
  const origin = new URL(base);
  if (origin.hostname !== 'localhost') throw new Error('Local fixtures only');
  const server = createServer((req, res) => {
    const url = new URL(req.url!, origin);
    if (accepts(decodeURIComponent(url.pathname))) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
      calls.push(url);
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      const start = Number(range?.[1] ?? 0);
      const end = Math.min(Number(range?.[2] || video.length - 1), video.length - 1);
      if (start > end) return res.writeHead(416).end();
      res.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes', ...(range && { 'Content-Range': 'bytes ' + start + '-' + end + '/' + video.length }) });
      return res.end(req.method === 'HEAD' ? undefined : video.subarray(start, end + 1));
    }
    const request = forward({ hostname: '127.0.0.1', port: origin.port, method: req.method,
      path: url.pathname + url.search, headers: req.headers }, response => {
      res.writeHead(response.statusCode!, response.headers);
      response.pipe(res);
    });
    request.on('error', () => res.destroy());
    res.once('close', () => request.destroy());
    req.pipe(request);
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  return { url: 'http://localhost:' + address.port, close: () => { server.close(); server.closeAllConnections(); } };
}
