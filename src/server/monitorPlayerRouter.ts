import { createRequire } from 'node:module';
import path from 'node:path';
import { Router } from 'express';

const requireFromServer = createRequire(path.resolve('package.json'));
const PLAYER_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'unsafe-inline'",
  "connect-src https:", "media-src https: blob:", "frame-ancestors 'self'",
  "base-uri 'none'", "form-action 'none'", 'sandbox allow-scripts',
].join('; ');

export function monitorPlayerRouter(production: boolean) {
  const router = Router();
  router.get('/', (_req, res) => {
    res.set({
      'Content-Security-Policy': PLAYER_CSP,
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), autoplay=(self), picture-in-picture=*',
    }).type('html').send(`<!doctype html>
<html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>مشغل غرفة المراقبة</title>
<style>body{margin:0;background:#090e16;color:white;font:14px system-ui}video{width:100%;height:100%;position:absolute;inset:0;object-fit:contain}button{position:absolute;inset:50% auto auto 50%;transform:translate(-50%,-50%);padding:12px 18px;color:white;background:#172438;border:1px solid #a7b5ca;border-radius:8px;font:inherit;cursor:pointer}#pip{inset:8px auto auto 8px;transform:none;min-height:44px;padding:6px 10px;font-size:12px}</style>
<video playsinline muted preload="none"></video>
<button id="play" type="button" hidden>تشغيل البث</button>
<button id="pip" type="button" aria-pressed="false" hidden>صورة داخل صورة</button>
<script defer crossorigin="anonymous" src="/api/v1/monitor-player/hls.js"></script>
<script defer crossorigin="anonymous" src="/api/v1/monitor-player/player.js"></script></html>`);
  });
  // Only these public scripts may be fetched by the player's opaque origin.
  router.get('/hls.js', (_req, res) => res.set('Access-Control-Allow-Origin', '*')
    .type('js').sendFile(requireFromServer.resolve('hls.js/dist/hls.min.js'), { dotfiles: 'allow' }));
  router.get('/player.js', (_req, res) => res.set('Access-Control-Allow-Origin', '*')
    .type('js').sendFile(path.resolve(production ? 'dist' : 'public', 'monitor-player.js'), { dotfiles: 'allow' }));
  return router;
}
