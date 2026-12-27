import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('production CSP is explicit, restrictive, and separates devCsp', async () => {
  const conf = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const { csp, devCsp, assetProtocol } = conf.app.security;

  assert.equal(typeof csp, 'string');
  assert.ok(csp.length > 0, 'production CSP must not be null or empty');
  assert.doesNotMatch(csp, /'unsafe-eval'/i, 'production CSP must not permit unsafe-eval');
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/i, 'script-src must not permit unsafe-inline');
  assert.doesNotMatch(csp, /localhost:\d+|127\.0\.0\.1|ws:/i, 'production CSP must not contain dev server origins');
  assert.doesNotMatch(csp, /\bhttps?:\s*(?:;|$)/i, 'production CSP must not allow arbitrary http/https origins');
  assert.match(csp, /object-src\s+'none'/i);
  assert.match(csp, /frame-src\s+'none'/i);
  assert.match(csp, /form-action\s+'none'/i);
  assert.match(csp, /base-uri\s+'self'/i);
  assert.match(csp, /worker-src\s+'self'\s+blob:/i);

  assert.equal(typeof devCsp, 'string');
  assert.match(devCsp, /localhost:1420/);

  assert.deepEqual(assetProtocol.scope, [], 'static assetProtocol scope must remain empty');
});

test('PdfViewer bundles worker locally and disables PDF scripting', async () => {
  const source = await readFile(new URL('../src/PdfViewer.tsx', import.meta.url), 'utf8');
  assert.match(source, /pdfjs-dist\/build\/pdf\.worker\.min\.mjs\?url/);
  assert.match(source, /enableScripting\s*:\s*false/);
});

test('Tauri capabilities omit broad fs/shell permissions and deny window creation', async () => {
  const capability = JSON.parse(await readFile(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  for (const denied of ['core:window:deny-create', 'core:webview:deny-create-webview', 'core:webview:deny-create-webview-window']) {
    assert.ok(capability.permissions.includes(denied), `missing ${denied}`);
  }
  for (const permission of capability.permissions) {
    assert.doesNotMatch(permission, /^fs:/, `unexpected fs permission: ${permission}`);
    assert.doesNotMatch(permission, /^shell:/, `unexpected shell permission: ${permission}`);
  }
});
