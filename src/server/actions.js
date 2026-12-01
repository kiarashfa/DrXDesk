// The fixed list of actions the browser may start. There is no generic command
// endpoint: each action validates its own arguments and runs known programs with
// argument arrays. Actions run as jobs (one at a time, logged, cancellable).

import { HttpError } from './http.js';
import { ApplyError, applyDrafts, undoLastApply } from '../core/apply.js';

const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0' };

const noArgs = (args) => {
  if (Object.keys(args ?? {}).length) throw new HttpError(400, 'This action takes no arguments');
  return {};
};

function applyArgs(args) {
  const { ids, expectHash, force } = args ?? {};
  const extra = Object.keys(args ?? {}).filter((k) => !['ids', 'expectHash', 'force'].includes(k));
  if (extra.length) throw new HttpError(400, `Unknown argument ${extra[0]}`);
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 100 ||
    !ids.every((x) => /^[0-9a-f]{12}$/.test(x))
  ) {
    throw new HttpError(400, 'ids must be 1 to 100 draft ids');
  }
  if (expectHash !== undefined && !/^[0-9a-f]{64}$/.test(expectHash))
    throw new HttpError(400, 'Bad expectHash');
  if (force !== undefined && typeof force !== 'boolean')
    throw new HttpError(400, 'force must be true or false');
  return { ids: [...new Set(ids)], expectHash, force: force === true };
}

/**
 * @param {{ ratesRepo: string, mediaRepo: string, dataDir: string }} config
 * @param {{ store?: any, stills?: () => Promise<Map<number, number>> }} [deps]
 */
export function createActions(config, deps = {}) {
  const { store, stills } = deps;
  // Apply and undo report expected refusals as a result, so the page can ask or explain.
  const refusal = (e) => {
    if (e instanceof ApplyError)
      return { ok: false, code: e.code, message: e.message, ...e.details };
    throw e;
  };
  return {
    'apply-drafts': {
      label: 'Apply drafts to the ratings file',
      validate: applyArgs,
      async run(ctx, args) {
        try {
          const r = await applyDrafts({
            ratesRepo: config.ratesRepo,
            deskDataDir: config.dataDir,
            store,
            ids: args.ids,
            expectHash: args.expectHash,
            force: args.force,
            frames: await stills(),
            log: (l) => ctx.log(l),
          });
          return { ok: true, ...r };
        } catch (e) {
          return refusal(e);
        }
      },
    },
    'undo-apply': {
      label: 'Undo the last apply',
      validate: noArgs,
      async run(ctx) {
        try {
          return {
            ok: true,
            ...(await undoLastApply({
              ratesRepo: config.ratesRepo,
              deskDataDir: config.dataDir,
              store,
              log: (l) => ctx.log(l),
            })),
          };
        } catch (e) {
          return refusal(e);
        }
      },
    },
    'repo-status': {
      label: 'Read the git status of both repositories',
      validate: noArgs,
      async run(ctx) {
        const repos = [
          ['DrXRates', config.ratesRepo],
          ['DrXMedia', config.mediaRepo],
        ];
        for (const [name, cwd] of repos) {
          if (ctx.signal.aborted) return;
          ctx.log(`${name}`);
          const r = await ctx.run(
            'git',
            ['-c', 'core.quotepath=off', 'status', '--short', '--branch'],
            {
              cwd,
              env: { ...process.env, ...GIT_ENV },
              timeoutMs: 60_000,
            },
          );
          if (r.cancelled) return;
          if (r.code !== 0) throw new Error(`git status failed in ${name}`);
        }
        return { ok: true };
      },
    },
  };
}
