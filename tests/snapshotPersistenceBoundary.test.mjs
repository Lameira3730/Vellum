import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

test('application data commands use the coordinated invoke wrapper', async () => {
  for (const name of await readdir(new URL('../src/data/', import.meta.url))) {
    if (!name.endsWith('.ts') || name === 'persistenceInvoke.ts') continue;
    const source = await readFile(new URL(`../src/data/${name}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /import\s*\{[^}]*\binvoke\b[^}]*\}\s*from\s*["']@tauri-apps\/api\/core["']/, name);
  }
});

test('frontend capability explicitly denies window and webview creation', async () => {
  const capability = JSON.parse(await readFile(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  for (const permission of ['core:window:deny-create', 'core:webview:deny-create-webview', 'core:webview:deny-create-webview-window']) assert.ok(capability.permissions.includes(permission));
});
