// Compare actual bytes, rather than checkout timestamps, before re-uploading
// static resources. Unrecognized/multipart ETags fall back to a full upload.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export function matchesObject(bytes, stat) {
  const etag = stat.match(/^Etag\s*:\s*"?([a-f0-9]{32})"?\s*$/im)?.[1];
  const size = stat.match(/^Content-Length\s*:\s*(\d+)\s*$/im)?.[1];
  return Number(size) === bytes.length && etag?.toLowerCase() === createHash('md5').update(bytes).digest('hex');
}

export async function uploadStatic(root, bucket, execute = promisify(execFile)) {
  if (!bucket || !/^[a-z0-9][a-z0-9-]+$/.test(bucket)) throw new Error('OSS_BUCKET is required');
  const dist = path.join(root, 'dist');
  const files = fs.readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter(item => item.isFile() && !item.name.endsWith('.html'))
    .map(item => path.join(item.parentPath, item.name))
    .filter(file => !path.relative(dist, file).startsWith(`assets${path.sep}`));
  let next = 0, uploaded = 0, skipped = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < files.length) {
      const file = files[next++];
      const key = path.relative(dist, file).split(path.sep).join('/');
      const destination = `oss://${bucket}/${key}`;
      const bytes = fs.readFileSync(file);
      let stat = '';
      try { stat = (await execute('ossutil', ['stat', destination])).stdout; }
      catch { /* Missing or unreadable metadata: upload, never skip blindly. */ }
      if (matchesObject(bytes, stat)) skipped++;
      else {
        await execute('ossutil', ['cp', '-f', file, destination]);
        uploaded++;
      }
      if ((uploaded + skipped) % 50 === 0) console.log(`Static resources: ${uploaded} uploaded, ${skipped} unchanged`);
    }
  }));
  console.log(`upload-static: ${uploaded} uploaded, ${skipped} unchanged`);
  return { uploaded, skipped };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  await uploadStatic(process.cwd(), process.env.OSS_BUCKET);
}
