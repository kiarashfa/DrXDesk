// The groups manifest of a film's dropped frames (groups.json next to the uploads):
//
//   { "lead": "<file>" | null, "groups": [ { "title": "optional text", "files": [...] } ] }
//
// The lead becomes the film's first frame and stands alone (a group of its own without
// a title, like the head post of a thread). Each group holds 1 to 4 frames shown
// together; its title becomes the scene title of those frames. Without a manifest the
// files are taken in upload order and grouped in fours.

export const MAX_GROUP = 4;
export const MAX_TITLE = 280;

export class GroupsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GroupsError';
  }
}

/** Scene titles: hashtags and line breaks are not part of a title. */
export const cleanTitle = (s) =>
  typeof s === 'string' ? s.replace(/#\S+/g, ' ').replace(/\s+/g, ' ').trim() || null : null;

/** The default arrangement: no separate lead, files in fours. */
export function defaultGroups(files) {
  const groups = [];
  for (let i = 0; i < files.length; i += MAX_GROUP) {
    groups.push({ title: null, files: files.slice(i, i + MAX_GROUP) });
  }
  return { lead: null, groups };
}

/**
 * Validate a manifest against the film's uploaded files. Returns a clean copy.
 * Every file must be placed exactly once (as the lead or in one group).
 * @param {unknown} input
 * @param {string[]} files stored names of the film's uploads
 */
export function validateGroups(input, files) {
  const fail = (m) => {
    throw new GroupsError(m);
  };
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Groups must be an object');
  const extra = Object.keys(input).filter((k) => !['lead', 'groups'].includes(k));
  if (extra.length) fail(`Unknown field ${extra[0]}`);
  const known = new Set(files);
  const seen = new Set();
  const place = (f) => {
    if (typeof f !== 'string' || !known.has(f)) fail(`Unknown file ${String(f).slice(0, 40)}`);
    if (seen.has(f)) fail(`${f} is placed twice`);
    seen.add(f);
  };
  const lead = input.lead ?? null;
  if (lead !== null) place(lead);
  if (!Array.isArray(input.groups)) fail('groups must be a list');
  const groups = input.groups.map((g, i) => {
    if (!g || typeof g !== 'object' || Array.isArray(g)) fail(`Group ${i + 1} is not an object`);
    const ex = Object.keys(g).filter((k) => !['title', 'files'].includes(k));
    if (ex.length) fail(`Unknown field ${ex[0]} in group ${i + 1}`);
    if (g.title != null && typeof g.title !== 'string') fail(`Group ${i + 1}: title must be text`);
    if (typeof g.title === 'string' && g.title.length > MAX_TITLE)
      fail(`Group ${i + 1}: title is longer than ${MAX_TITLE} characters`);
    if (!Array.isArray(g.files) || g.files.length < 1 || g.files.length > MAX_GROUP)
      fail(`Group ${i + 1} must hold 1 to ${MAX_GROUP} frames`);
    g.files.forEach(place);
    return { title: cleanTitle(g.title), files: [...g.files] };
  });
  const missing = files.filter((f) => !seen.has(f));
  if (missing.length) fail(`${missing.length} uploaded file(s) are not placed in a group`);
  return { lead, groups };
}

/**
 * Files in frame order with their group position: [{ file, slot, title }], where slot
 * numbers the lead (if any) and the groups from 0 in order.
 */
export function frameOrder(manifest) {
  const out = [];
  let slot = 0;
  if (manifest.lead) out.push({ file: manifest.lead, slot: slot++, title: null, lead: true });
  for (const g of manifest.groups) {
    for (const file of g.files) out.push({ file, slot, title: cleanTitle(g.title), lead: false });
    slot++;
  }
  return out;
}

/**
 * Bring a saved manifest in line with the current uploads: drop files that were
 * removed, add new files at the end in groups of up to four.
 */
export function reconcileGroups(manifest, files) {
  const known = new Set(files);
  const lead = manifest?.lead && known.has(manifest.lead) ? manifest.lead : null;
  const placed = new Set(lead ? [lead] : []);
  const groups = [];
  for (const g of manifest?.groups ?? []) {
    const kept = (g.files ?? []).filter((f) => known.has(f) && !placed.has(f));
    kept.forEach((f) => placed.add(f));
    if (kept.length) groups.push({ title: cleanTitle(g.title), files: kept });
  }
  const added = files.filter((f) => !placed.has(f));
  for (let i = 0; i < added.length; i += MAX_GROUP) {
    groups.push({ title: null, files: added.slice(i, i + MAX_GROUP) });
  }
  return { lead, groups };
}
