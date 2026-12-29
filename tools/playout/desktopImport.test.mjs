// Isolated loopback contract, ephemeral application profile and synthetic footage only.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
export default async function trial({ desk, dir }) {
  const movie = await readFile(join(dir,'windows','Demo','opening.mp4'));
  const session = 'nrcs_sid=' + 'Q'.repeat(43);
  const calls = [];
  const server = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const name = u.pathname.split('/').pop();
    calls.push(name);
    for await (const chunk of req) void chunk;
    const query = Object.fromEntries(u.searchParams);
    const meta = { title: 'نشرة اختبار محلية', id: 'show1', version: 'b'.repeat(64), time: '17:45' };
    const item = {
      id: 'story-1',
      reference: 'material-1',
      kind: 'video',
      downloadable: true,
      title: 'مقدمة من المكتبة',
      duration: 15,
      mediaName: 'opening.mp4',
    };
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('X-Madar-Playout', '1');
    if (name === 'login') {
      res.setHeader('Set-Cookie', session + '; HttpOnly; Path=/');
      res.end('{"success":true}');
    } else if (req.headers.cookie !== session) {
      res.writeHead(401);
      res.end('{}');
    } else if (name === 'catalog') res.end(JSON.stringify({ ...query, items: [meta] }));
    else if (name === 'rundown') res.end(JSON.stringify({ ...query, ...meta, items: [item] }));
    else if (
      name === 'download' &&
      query.reference === item.reference &&
      query.itemId === item.id &&
      query.version === meta.version
    ) {
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''opening.mp4");
      res.setHeader('X-Madar-Media-Size', String(movie.length));
      res.end(movie);
    } else if (name === 'logout') res.end('{}');
    else {
      res.writeHead(404);
      res.end('{}');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const js = (code) => desk.webContents.executeJavaScript(code, true);
  const click = (selector) => js('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const until = async (code) => {
    const start = Date.now();
    while (!(await js(code))) {
      if (Date.now() - start > 12000)
        throw Error(code + ' ' + calls.join(',') + ' ' + (await js('document.body.innerText.slice(-450)')));
      await wait(100);
    }
  };
  try {
    await until('document.getElementById("saveStatus").innerText==="قائمة محلية"');
    await click('#server');
    await js(
      'document.querySelector("#origin").value="http://127.0.0.1:' +
        server.address().port +
        '";document.querySelector("#username").value="test@example.invalid";document.querySelector("#password").value="SYNTHETIC_INPUT_ONLY";void 0',
    );
    await click('#login button');
    await until('!!document.querySelector("#catalog")');
    await click('#catalog button');
    await until('!!document.querySelector("#pick")');
    await click('#importForm button');
    await until('document.querySelectorAll("#rows tr").length===1');
    await click('#downloads');
    await until('!!document.querySelector("#rows .status.ready")');
    await click('#server');
    await click('#logout');
    await until('!document.querySelector("dialog").open');
    for (let i = 0; i < 30 && !calls.includes('logout'); i++) await wait(50);
    assert.deepEqual(calls, ['login', 'catalog', 'rundown', 'download', 'logout']);
    server.close();
    server.closeAllConnections();
    await js('desk.onReport(s=>window.last=s);void 0');
    await click('#cue');
    await until('last.cueState==="ready"');
    await click('#take');
    await until('last.state==="playing"&&last.position>1.1');
    const stored = JSON.stringify(await js('desk.load()'));
    assert(!stored.includes(session) && !stored.includes('SYNTHETIC_INPUT_ONLY'));
    await desk.webContents.capturePage();
    await wait(350);
    await writeFile(join(dir, 'offline.png'), (await desk.webContents.capturePage()).toPNG());
    await click('#stop');
    await until('last.state==="idle"');
  } finally {
    if (server.listening) server.close();
    server.closeAllConnections();
  }
}
