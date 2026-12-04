import { defineSite } from './standards/site.ts';

// The online demo (npm run build:demo), served under /DrXDesk/. The specs of this folder start the
// real desk server themselves; only the shared standards use this site.
export default defineSite({
  name: 'DrXDesk',
  dir: 'dist-demo',
  base: '/DrXDesk/',
  // The demo has no cookie bar and no analytics: it never calls out. Film posters come from TMDB on purpose.
  analytics: false,
  allowExternal: [/^https:\/\/image\.tmdb\.org\//],
});
