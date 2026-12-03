// Clean URL files are hardlinks to already uploaded .html objects. Copy them
// inside OSS instead of transferring their identical payloads from GitHub again.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export function cleanUrlCopies(root) {
  const sources = new Map();
  const inode = file => { const s = fs.statSync(file, { bigint: true }); return `${s.dev}:${s.ino}`; };
  const dist = path.join(root, 'dist');
  for (const item of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!item.isFile() || !item.name.endsWith('.html')) continue;
    const file = path.join(item.parentPath, item.name);
    sources.set(inode(file), path.relative(dist, file).split(path.sep).join('/'));
  }
  const copies = [];
  for (const folder of ['dist-clean-root', 'dist-clean-nested']) {
    const dir = path.join(root, folder);
    if (!fs.existsSync(dir)) continue;
    for (const item of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!item.isFile()) continue;
      const file = path.join(item.parentPath, item.name);
      const source = sources.get(inode(file));
      if (!source) throw new Error(`Clean URL has no staged HTML source: ${file}`);
      copies.push({ source, target: path.relative(dir, file).split(path.sep).join('/') });
    }
  }
  return copies;
}

export async function copyCleanUrls(root, bucket) {
  if (!bucket || !/^[a-z0-9][a-z0-9-]+$/.test(bucket)) throw new Error('OSS_BUCKET is required');
  const copies = cleanUrlCopies(root);
  const exec = promisify(execFile);
  let next = 0, complete = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < copies.length) {
      const { source, target } = copies[next++];
      // ossutil v1 does not reliably preserve source headers on remote copies.
      // Set them explicitly: otherwise browsers receive compressed HTML bytes
      // as an opaque object, and the CDN may gzip those bytes a second time.
      await exec('ossutil', ['cp', '-f', '--meta',
        'Content-Type:text/html; charset=utf-8#Content-Encoding:gzip#Cache-Control:no-cache',
        `oss://${bucket}/${source}`, `oss://${bucket}/${target}`]);
      complete++;
      if (complete % 50 === 0) console.log(`Clean URLs: ${complete}/${copies.length}`);
    }
  }));
  console.log(`copy-clean-urls: copied ${complete} aliases within OSS`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  await copyCleanUrls(process.cwd(), process.env.OSS_BUCKET);
}
