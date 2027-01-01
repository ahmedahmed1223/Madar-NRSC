import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { submitWorkspaceLogin } from './workspace-login';

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  for (const status of [200, 401]) {
    let submissions = 0;
    await page.route('http://127.0.0.1:3999/**', route => {
      if (route.request().method() === 'POST') {
        submissions++;
        return route.fulfill({ status, body: '{}' });
      }
      return route.fulfill({ contentType: 'text/html', body: `
        <button type="submit" onclick="fetch('/api/v1/auth/login', {method:'POST'})
          .then(r => { if (r.ok) setTimeout(() => document.body.innerHTML = '<main>Loaded</main>', 5500); })">Login</button>` });
    });
    const started = performance.now();
    await page.goto('http://127.0.0.1:3999/');
    const submit = () => submitWorkspaceLogin(page);
    if (status === 200) {
      await submit();
      assert(performance.now() - started >= 5500);
    } else await assert.rejects(submit(), /HTTP 401/);
    assert.equal(submissions, 1);
    await page.unrouteAll({ behavior: 'wait' });
  }
  console.log('Delayed workspace included and rejected login stopped after one submission');
} finally { await browser.close(); }
