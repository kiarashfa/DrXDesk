// Tests must never run with git writes enabled: stop the whole run if the variable is set.
import { WRITE_ENV } from '../../src/core/git.js';

if (process.env[WRITE_ENV] !== undefined) {
  throw new Error(`${WRITE_ENV} is set; unset it before running tests`);
}
