/**
 * Serves the site and the API together, the way Vercel does.
 *
 *   node scripts/dev-server.mjs            # http://localhost:3000
 *
 * The API needs SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY,
 * from the environment or scripts/db/.env. Without them only the site works.
 * Staging only: it refuses the production project.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from '../server/api.mjs';
import { connect } from '../server/supabase.mjs';

const PRODUCTION = 'dosdtqccclkignnqtjmq';
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.txt': 'text/plain' };
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export function serve({ db, env, port = 3000 }) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://' + req.headers.host);
      if (/^\/(api\/v1(\/|$)|skill\.(md|json)$)/.test(url.pathname)) {
        if (url.pathname.startsWith('/skill')) url.searchParams.set('path', url.pathname.slice(1));
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const request = new Request(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
        const answer = await handle(request, { db, env });
        res.writeHead(answer.status, Object.fromEntries(answer.headers));
        return res.end(Buffer.from(await answer.arrayBuffer()));
      }
      const file = path.join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
      // Only what the site itself is made of: no dotfiles, so no .env.
      const inside = file.startsWith(root + path.sep) && !path.relative(root, file).split(path.sep).some(p => p.startsWith('.'));
      const found = inside && TYPES[path.extname(file)] && existsSync(file);
      res.writeHead(found ? 200 : 404, { 'content-type': found ? TYPES[path.extname(file)] : TYPES['.html'], 'cache-control': 'no-store' });
      res.end(await readFile(found ? file : path.join(root, '404.html')));
    } catch (error) {
      console.error(error);
      res.writeHead(500).end();
    }
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const envFile = path.join(root, 'scripts', 'db', '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const env = process.env;
  if (env.SUPABASE_URL?.includes(PRODUCTION)) throw new Error('This points at production. Use a staging project.');
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY || !env.SUPABASE_SECRET_KEY) {
    console.warn('The API is off: fill in scripts/db/.env with staging values.');
  }
  const server = await serve({ db: connect(env), env, port: Number(env.PORT) || 3000 });
  console.log('http://localhost:' + server.address().port);
}
