// The steps of a release, in order. Plain data with no imports, shared by the release
// engine (src/core/release.js) and the browser demo (src/ui/demo/).
//
// frames: only when frames go out; optional: only when asked for; button: waits for a
// click (commits and pushes).

export const STEPS = Object.freeze([
  { id: 'pre', repo: 'both', label: 'Preflight' },
  { id: 'pub', repo: 'media', label: 'Publish frames', frames: true },
  { id: 'mc', repo: 'media', label: 'Commit DrXMedia', button: true, frames: true },
  { id: 'mp', repo: 'media', label: 'Push DrXMedia', button: true, frames: true },
  { id: 'live', repo: 'media', label: 'Live check', frames: true },
  { id: 'data', repo: 'rates', label: 'Build data' },
  { id: 'churn', repo: 'rates', label: 'Churn check' },
  { id: 'build', repo: 'rates', label: 'Full site build', optional: true },
  { id: 'rc', repo: 'rates', label: 'Commit DrXRates', button: true },
  { id: 'rp', repo: 'rates', label: 'Push DrXRates', button: true },
  { id: 'deploy', repo: 'rates', label: 'Deploy' },
]);

/** States after which the release moves on to the next step. */
export const FINISHED = Object.freeze(new Set(['done', 'skip', 'rehearsed']));

/** The typed confirmation that lets a release go on without the live check. */
export const OVERRIDE_PHRASE = 'push anyway';
