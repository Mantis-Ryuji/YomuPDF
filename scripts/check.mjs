// Run without npm install. Keep the browser package separate from test assets.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../', import.meta.url));
const ext = path.join(base, 'extension');
const read = (name) => readFileSync(path.join(ext, name), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const project = JSON.parse(read('../package.json'));
assert.equal(manifest.version, project.version);
assert.ok(read('viewer.html').includes('Yomu PDF ' + manifest.version));
assert.deepEqual(manifest.permissions, ['activeTab']);
assert.equal(manifest.host_permissions, undefined);
assert.equal(manifest.manifest_version, 3);
for (const file of [
  ...Object.values(manifest.icons),
  manifest.background.service_worker,
  'vendor/pdfjs/LICENSE',
  'vendor/pdfjs/pdf.min.mjs',
  'vendor/pdfjs/pdf.worker.min.mjs',
])
  assert.ok(existsSync(path.join(ext, file)), file);
for (const id of ['useCache', 'saveTerms']) {
  const input = read('viewer.html').match(new RegExp('<input[^>]*id="' + id + '"[^>]*>'))?.[0];
  assert.ok(input && !/checked/.test(input), id + ' must default to off');
}
const files = readdirSync(ext, { recursive: true });
for (const name of files) {
  const file = path.join(ext, name);
  const info = lstatSync(file);
  assert.ok(!info.isSymbolicLink(), name);
  if (info.isDirectory()) continue;
  const key = name.split(path.sep).join('/');
  if (key.startsWith('vendor/pdfjs/')) {
    assert.match(key, /\/(?:LICENSE(?:_\w+)?|[^/]+\.(?:bcmap|icc|pfb|ttf|wasm|mjs|js))$/);
    continue;
  }
  assert.match(key, /^(?:icons\/\d+\.png|[\w-]+\.(?:js|mjs|css|html)|manifest\.json)$/);
  if (/\.m?js$/.test(name)) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    for (const m of read(name).matchAll(/from ['"](\.[^'"]+)['"]/g)) {
      assert.ok(existsSync(path.resolve(path.dirname(file), m[1])), m[1]);
    }
  }
}
console.log('Yomu PDF ' + manifest.version + ' package checks passed.');
