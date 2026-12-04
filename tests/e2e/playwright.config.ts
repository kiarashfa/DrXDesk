import site from './site.config.ts';
import { defineE2E } from './standards/config.ts';

// Needs both builds first: npm run build && npm run build:demo. Each spec file starts the real
// server (static files, security headers) and answers the API calls itself, so no repo is read or
// written. One worker: the specs share the machine's ports and the sharp image pipeline.
export default defineE2E(site, {
  workers: 1,
  timeout: 30_000,
  use: { viewport: { width: 1360, height: 900 } },
  // CI runs only the shared standards on the demo; the desk specs above need the local builds and data.
  ciStandardsOnly: true,
});
