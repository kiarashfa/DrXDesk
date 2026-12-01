/**
 * App icons of Dr. X Desk: the ring and gold of Dr. X Rates, with a pen nib (the desk where
 * ratings are written). Edit the values below and run `npm run brand:icons`; the layout is
 * in icons.mjs. Paths are relative to the repository root.
 */
export default {
  background: '#0f0e0c',
  ink: '#c9a86a',
  // Drawn on a 512 x 512 canvas inside the ring (radius 197, stroke 36).
  mark: (bg, ink) =>
    `<path d="M196 150 H316 V214 C316 262 284 312 256 372 C228 312 196 262 196 214 Z" fill="${ink}"/>` +
    `<rect x="186" y="128" width="140" height="22" rx="6" fill="${ink}"/>` +
    `<circle cx="256" cy="246" r="15" fill="${bg}"/>` +
    `<rect x="252" y="258" width="8" height="118" fill="${bg}"/>`,
  dir: 'src/ui/public',
};
