// The fixed list of actions the browser may start. There is no generic command
// endpoint: each action validates its own arguments and runs known programs with
// argument arrays. Actions run as jobs (one at a time, logged, cancellable).

import { HttpError } from './http.js';

const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_OPTIONAL_LOCKS: '0' };

const noArgs = (args) => {
  if (Object.keys(args ?? {}).length) throw new HttpError(400, 'This action takes no arguments');
  return {};
};

/**
 * @param {{ ratesRepo: string, mediaRepo: string }} config
 */
export function createActions(config) {
  return {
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
