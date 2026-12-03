import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { packHtml, packDeploy } from './pack-deploy.mjs';
import { cleanUrlCopies } from './copy-clean-urls.mjs';
import { matchesObject, uploadStatic } from './upload-static.mjs';
import { createHash } from 'node:crypto';

test('preserves classic script order, JSON-LD and attributed blocks', () => {
  const code = 'window.example = 1;'.repeat(100);
  const css = '.example{color:green}'.repeat(100);
  const special = `<script type="application/ld+json">${JSON.stringify({ text: code })}</script><style id="dynamic">${css}</style>`;
  const input = `<script>window.first=1;</script><style>${css}</style><script>${code}</script>${special}`;
  const assets = new Map();
  const packed = packHtml(input, (name, value) => assets.set(name, value));
  assert(packed.startsWith('<script>window.first=1;</script><link rel="stylesheet"'));
  assert(packed.includes(special));
  assert(!packed.includes('defer'));
  assert(!packed.includes('async'));
  assert.deepEqual(new Set(assets.values()), new Set([css, code]));
  for (const [name, value] of assets) {
    const tag = name.endsWith('.js') ? `<script src="/assets/${name}"></script>` : `<link rel="stylesheet" href="/assets/${name}">`;
    assert(packed.includes(tag));
    assert.equal(packHtml(input, () => {}), packed);
  }
});

test('gzip preserves page metadata/content and clean URL hardlinks; shared assets deduplicate', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rexpand-pack-'));
  try {
    fs.mkdirSync(path.join(root, 'dist'));
    fs.mkdirSync(path.join(root, 'dist-clean-root'));
    const code = 'window.example = 1;'.repeat(100);
    const html = `<title>案例</title><main>Torc Robotics #19865</main><script>${code}</script>`;
    fs.writeFileSync(path.join(root, 'dist', 'index.html'), html);
    fs.writeFileSync(path.join(root, 'dist', 'cases.html'), html);
    fs.linkSync(path.join(root, 'dist', 'cases.html'), path.join(root, 'dist-clean-root', 'cases'));
    const result = packDeploy(root);
    assert.equal(result.pages, 2);
    assert.equal(result.assets, 1);
    assert.deepEqual(cleanUrlCopies(root), [{ source: 'cases.html', target: 'cases' }]);
    const page = fs.readFileSync(path.join(root, 'dist', 'cases.html'));
    assert.deepEqual(page, fs.readFileSync(path.join(root, 'dist-clean-root', 'cases')));
    const decoded = gunzipSync(page).toString();
    assert(decoded.includes('<title>案例</title><main>Torc Robotics #19865</main>'));
    const name = decoded.match(/src="\/assets\/([^"]+)"/)[1];
    assert.equal(gunzipSync(fs.readFileSync(path.join(root, 'dist', 'assets', name))).toString(), code);
    assert(result.after < result.before / 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('rejects clean aliases without an uploaded source', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rexpand-copy-'));
  try {
    fs.mkdirSync(path.join(root, 'dist'));
    fs.mkdirSync(path.join(root, 'dist-clean-root'));
    fs.writeFileSync(path.join(root, 'dist-clean-root', 'missing'), 'no source');
    assert.throws(() => cleanUrlCopies(root), /no staged HTML source/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('static skip requires equal content, not just equal file size', () => {
  const bytes = Buffer.from('same');
  const md5 = createHash('md5').update(bytes).digest('hex');
  assert(matchesObject(bytes, `Etag : "${md5.toUpperCase()}"\nContent-Length : 4\n`));
  assert(!matchesObject(Buffer.from('diff'), `Etag : ${md5}\nContent-Length : 4\n`));
  assert(!matchesObject(bytes, `Etag : ${md5}-2\nContent-Length : 4\n`));
  assert(!matchesObject(bytes, ''));
});

test('uploads missing/changed static resources and skips only matching bytes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rexpand-upload-'));
  try {
    const dist = path.join(root, 'dist');
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'same.png'), 'same');
    fs.writeFileSync(path.join(dist, 'changed.png'), 'new!');
    fs.writeFileSync(path.join(dist, 'missing.png'), 'new');
    fs.writeFileSync(path.join(dist, 'index.html'), 'excluded');
    fs.writeFileSync(path.join(dist, 'assets', 'app.js'), 'excluded');
    const uploads = [];
    const md5 = createHash('md5').update('same').digest('hex');
    const result = await uploadStatic(root, 'test-bucket', async (exe, args) => {
      assert.equal(exe, 'ossutil');
      if (args[0] === 'stat') {
        if (args[1].endsWith('missing.png')) throw new Error('404');
        return { stdout: `Etag : ${md5}\nContent-Length : 4\n` };
      }
      uploads.push(args.at(-1));
      return { stdout: '' };
    });
    assert.deepEqual(result, { uploaded: 2, skipped: 1 });
    assert.deepEqual(new Set(uploads), new Set(['oss://test-bucket/changed.png', 'oss://test-bucket/missing.png']));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
