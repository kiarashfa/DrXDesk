// Command line for the encode job, run as a child process so cancelling can end it at
// once and a crash cannot take the server down. Encodes the dropped frames of the given
// films into the encode folder, then verifies those outputs.
//
//   node src/pipeline/encode-cli.js --encoded <dir> --uploads <dir> --ids 603,604
//        [--workers 4] [--verify-only] [--repair]
//
// Prints one line per event; lines starting with "progress " are read by the job.
// Exit codes: 0 done (or stopped cleanly), 1 failures or damaged outputs, 2 refused.

import path from 'node:path';
import { createFrames } from '../core/frames.js';
import { EncodeError, dropDamaged, encodeSources, verifyEncoded } from './encode.js';

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const encodedDir = opt('--encoded');
const uploadsDir = opt('--uploads');
const ids = String(opt('--ids') ?? '')
  .split(',')
  .filter(Boolean)
  .map(Number);
const workers = Number(opt('--workers') ?? 4);

if (!encodedDir || !uploadsDir || !ids.length || !ids.every((n) => Number.isInteger(n) && n > 0)) {
  console.error('usage: encode-cli.js --encoded <dir> --uploads <dir> --ids 1,2');
  process.exit(2);
}

const frames = createFrames({
  uploadsDir: path.resolve(uploadsDir),
  mediaRepo: '',
  encodedDir: path.resolve(encodedDir),
  cacheDir: '',
});
const sources = [];
for (const id of ids) {
  for (const s of await frames.sources(id)) sources.push({ key: s.key, src: s.src, file: s.abs });
}
const keys = [...new Set(sources.map((s) => s.key))];
const kb = (n) => `${Math.round(n / 1024)} KB`;

try {
  if (!args.includes('--verify-only')) {
    const r = await encodeSources({
      encodedDir: path.resolve(encodedDir),
      sources,
      workers,
      onEvent(e) {
        if (e.type === 'start')
          console.log(`progress ${e.done}/${e.total} start: ${e.todo} to encode (${e.enc})`);
        else if (e.type === 'file')
          console.log(`progress ${e.done}/${e.total} ${e.kind} ${e.key} ${kb(e.bytes)}`);
        else if (e.type === 'failed') console.log(`failed ${e.kind} ${e.src}: ${e.error}`);
      },
    });
    if (r.stopped) {
      console.log(`stopped: ${r.done}/${r.total} done; start the encode again to resume`);
      process.exit(0);
    }
    console.log(`encoded: ${r.done}/${r.total} done, ${r.failed} failed`);
    if (r.failed) process.exit(1);
  }
  const v = await verifyEncoded({ encodedDir: path.resolve(encodedDir), keys });
  console.log(`verify: ${v.ok} intact, ${v.pending} not encoded, ${v.bad.length} damaged`);
  for (const b of v.bad) console.log(`damaged ${b.kind} ${b.key}: ${b.problem}`);
  if (v.bad.length && args.includes('--repair')) {
    await dropDamaged(path.resolve(encodedDir), v.bad);
    console.log('removed the damaged outputs; start the encode again to redo them');
  }
  process.exit(v.bad.length ? 1 : 0);
} catch (e) {
  console.log(e instanceof EncodeError ? `refused: ${e.message}` : `error: ${e.message}`);
  process.exit(e instanceof EncodeError ? 2 : 1);
}
