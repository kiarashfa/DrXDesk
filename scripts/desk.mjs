// Launcher: starts the DrXDesk server and opens it in the default browser.
//
//   node scripts/desk.mjs                 normal start (git commit and push enabled)
//   node scripts/desk.mjs --no-git-write  rehearsal: every git write is refused
//   options: --no-open (print the link only), --port <n> (first port to try)
//
// The browser is signed in through a one-time link; the link printed here works once.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DESK_ROOT, loadConfig, checkRepos } from '../src/core/config.js';
import { loadKeys } from '../src/core/keys.js';
import { WRITE_ENV } from '../src/core/git.js';
import { run } from '../src/core/proc.js';
import { startServer } from '../src/server/start.js';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const portArg = argv.includes('--port') ? Number(argv[argv.indexOf('--port') + 1]) : null;

if (flag('--no-git-write')) delete process.env[WRITE_ENV];
else process.env[WRITE_ENV] = '1';

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  const child = spawn(cmd, args, {
    shell: false,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', () => console.log('Could not open the browser; open the link above yourself.'));
  child.unref();
}

async function ensureBuilt() {
  if (existsSync(path.join(DESK_ROOT, 'dist', 'index.html'))) return;
  console.log('Building the interface (first start)...');
  const vite = path.join(DESK_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const r = await run(process.execPath, [vite, 'build', '--config', 'config/vite.config.js'], {
    cwd: DESK_ROOT,
    timeoutMs: 5 * 60_000,
  });
  if (r.code !== 0) {
    console.error(r.stderr || r.stdout);
    throw new Error('The interface build failed');
  }
}

async function main() {
  const config = await loadConfig();
  if (portArg) config.port = portArg;
  for (const p of checkRepos(config)) console.warn(`Warning: ${p}`);
  const keys = await loadKeys(config.ratesRepo);
  await ensureBuilt();
  const desk = await startServer({ config, keys });
  const link = desk.launchUrl();
  console.log(
    `DrXDesk ${process.env[WRITE_ENV] === '1' ? '' : '(rehearsal: git writes off) '}is running at ${desk.url}`,
  );
  console.log(`Sign-in link (works once): ${link}`);
  console.log('Close this window or press Ctrl+C to stop.');
  if (!flag('--no-open')) openBrowser(link);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('Stopping...');
    await desk.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGBREAK', stop);
}

main().catch((e) => {
  console.error(`DrXDesk could not start: ${e.message}`);
  process.exit(1);
});
