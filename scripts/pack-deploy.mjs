// Share large inline scripts/styles across prerendered pages, then gzip HTML.
// index.html remains the editable source; only deployment outputs are changed.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

export function packHtml(html, saveAsset) {
  return html.replace(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/gi, (tag, kind, attrs, body) => {
    kind = kind.toLowerCase();
    // Keep JSON-LD and attribute-bearing blocks inline. Classic scripts stay
    // synchronous, in their original parser order (no async/defer).
    if (attrs.trim() || Buffer.byteLength(body) < 1024) return tag;
    const ext = kind === 'script' ? 'js' : 'css';
    const hash = createHash('sha256').update(body).digest('hex').slice(0, 24);
    const name = `${hash}.${ext}`;
    saveAsset(name, body);
    return kind === 'script'
      ? `<script src="/assets/${name}"></script>`
      : `<link rel="stylesheet" href="/assets/${name}">`;
  });
}

export function packDeploy(root, compress = true) {
  const dist = path.join(root, 'dist');
  const assetDir = path.join(dist, 'assets');
  fs.mkdirSync(assetDir, { recursive: true });
  let before = 0, after = 0, pages = 0;
  const assets = new Set();
  for (const item of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!item.isFile() || !item.name.endsWith('.html')) continue;
    const file = path.join(item.parentPath, item.name);
    const raw = fs.readFileSync(file);
    if (raw[0] === 0x1f && raw[1] === 0x8b) throw new Error(`Already packed: ${file}`);
    const packed = packHtml(raw.toString('utf8'), (name, body) => {
      if (assets.has(name)) return;
      fs.writeFileSync(path.join(assetDir, name), compress ? gzipSync(body, { level: 9 }) : body);
      assets.add(name);
    });
    const output = compress ? gzipSync(packed, { level: 9 }) : Buffer.from(packed);
    // Write in place: og-pages.mjs hardlinks clean URLs to these HTML files,
    // so all aliases retain exactly the same packed bytes.
    fs.writeFileSync(file, output);
    before += raw.length;
    after += output.length;
    pages++;
  }
  console.log(`pack-deploy: ${pages} HTML files, ${assets.size} shared assets; HTML ${before} -> ${after} bytes (${Math.round((1 - after / before) * 100)}% smaller)`);
  return { pages, assets: assets.size, before, after };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  packDeploy(process.cwd(), !process.argv.includes('--no-gzip'));
}
