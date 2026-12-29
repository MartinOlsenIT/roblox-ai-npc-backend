import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

test('with no or a short password set, nobody gets in', async () => {
  for (const bindings of [{}, { DASHBOARD_PASSWORD: 'short' }]) {
    const mf = new Miniflare(convertV4MiniflareOptions({
      modules: ['index.js', 'auth.js', 'html.js', 'repute.js', 'feuds.js'].map((f) => ({ type: 'ESModule', path: SRC + f })),
      compatibilityDate: '2026-01-01',
      d1Databases: { DB: 'x' },
      bindings,
    }));
    try {
      const res = await mf.dispatchFetch('https://dash.test/', { redirect: 'manual' });
      assert.equal(res.status, 503);
      const login = await mf.dispatchFetch('https://dash.test/login', {
        method: 'POST', redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://dash.test' },
        body: 'password=',
      });
      assert.equal(login.status, 503);
      assert.equal(login.headers.get('set-cookie'), null);
    } finally {
      await mf.dispose();
    }
  }
});
