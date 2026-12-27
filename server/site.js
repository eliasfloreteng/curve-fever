// The site itself, served from the repository root. Only what is listed here is
// public; everything else is a 404.
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const FILES = ['index.html', 'sw.js', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml'];
const FOLDERS = ['css', 'js', 'img'];

const paths = new Map([['/', 'index.html'], ...FILES.map((file) => [`/${file}`, file])]);
for (const folder of FOLDERS) {
  for (const file of new Bun.Glob('*.*').scanSync(join(ROOT, folder))) {
    paths.set(`/${folder}/${file}`, `${folder}/${file}`);
  }
}

export async function site(req) {
  const path = paths.get(new URL(req.url).pathname);
  if (!path) return new Response('Not found\n', { status: 404 });
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response('Method not allowed\n', { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  const file = Bun.file(join(ROOT, path));
  const { size, mtimeMs } = await file.stat();
  const etag = `W/"${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}"`;
  const headers = {
    etag,
    // Browsers ask every time, so nobody mixes scripts from two versions.
    'cache-control': path.startsWith('img/') ? 'public, max-age=86400' : 'no-cache',
    'x-content-type-options': 'nosniff',
  };
  const known = req.headers.get('if-none-match')?.split(',').some((tag) => tag.trim() === etag);
  if (known) return new Response(null, { status: 304, headers });
  if (path.endsWith('.webmanifest')) headers['content-type'] = 'application/manifest+json';
  return new Response(file, { headers });
}
