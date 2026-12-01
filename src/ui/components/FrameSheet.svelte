<script>
  // The frame sheet of one film: size meter and checks, drop line, frames already
  // published (greyed), the lead, then groups of up to four with optional scene titles.
  // Every change is saved to the server at once; the numbering shown is the server's
  // dry run of a publish, so it is what the release will do.
  import {
    getFramesList,
    getSheet,
    previewUrl,
    publishedUrl,
    removeUpload,
    runAction,
    saveGroups,
    stopEncode,
    uploadFile,
  } from '../lib/api.js';
  import { say } from '../lib/toast.svelte.js';

  /** @type {{ id: number, summary?: object }} */
  let { id, summary = $bindable(null) } = $props();

  const MAX = 4;
  const pad = (n) => String(n).padStart(3, '0');
  const mb = (b) => (b / 1e6).toFixed(1);

  let sheet = $state(null);
  let meter = $state(null);
  let error = $state('');
  let lead = $state(null);
  let groups = $state([]);
  let busy = $state(0); // uploads in progress
  let encoding = $state(null); // { done, total }
  let stopping = $state(false);
  let over = $state(null); // drop target key
  let dragged = $state(null); // file being moved inside the sheet
  let lightbox = $state(null); // index into frames
  let compare = $state(null); // { a, b }
  let fileInput = $state();

  let published = $derived(sheet?.published.frames ?? []);
  let hasPublished = $derived(published.length > 0);
  let byFile = $derived(new Map((sheet?.uploads ?? []).map((u) => [u.file, u])));
  let plan = $derived(new Map((sheet?.plan?.frames ?? []).map((f) => [f.file, f])));
  let nextFrame = $derived(hasPublished ? Math.max(...published.map((f) => f.frame)) + 1 : 1);
  let total = $derived((lead ? 1 : 0) + groups.reduce((n, g) => n + g.files.length, 0));
  let notEncoded = $derived(
    sheet ? sheet.encode.total * 2 - sheet.encode.full - sheet.encode.thumb : 0,
  );

  // Warnings per file, for the tile labels.
  let tileWarn = $derived.by(() => {
    /** @type {Record<string, string>} */
    const m = {};
    if (!sheet) return m;
    for (const p of sheet.warnings.near) {
      const other = p.published ? `published ${p.b.slice(1).padStart(3, '0')}` : label(p.a);
      m[p.published ? p.a : p.b] = `Looks like ${other}`;
    }
    for (const a of sheet.warnings.aspect) m[a.file] ??= `${a.ratio}:1`;
    for (const u of sheet.warnings.unreadable) m[u.file] = 'Cannot read';
    for (const f of sheet.plan?.frames ?? [])
      if (f.state === 'published') m[f.file] = `Already published as ${pad(f.frame)}`;
    // Files the numbering skipped (published for another film, or a byte-identical copy).
    if (sheet.plan)
      for (const u of sheet.uploads) if (!plan.has(u.file)) m[u.file] = 'Skipped, see the note';
    return m;
  });

  function label(file) {
    const f = plan.get(file);
    return f ? pad(f.frame) : (byFile.get(file)?.original ?? file);
  }

  // Every frame in order, for the full-size preview.
  let frames = $derived([
    ...published.map((f) => ({
      src: publishedUrl(id, f.frame, true),
      colour: `#${f.colour}`,
      label: `${pad(f.frame)} · published`,
      detail: `${f.w}×${f.h}`,
    })),
    ...(lead ? [lead] : []).map((file) => entry(file, 'lead')),
    ...groups.flatMap((g, gi) =>
      g.files.map((file, k) =>
        entry(
          file,
          `group ${gi + 1}${g.title ? ` “${g.title}”` : ''}, ${k + 1} of ${g.files.length}`,
        ),
      ),
    ),
  ]);
  function entry(file, where) {
    const u = byFile.get(file);
    return {
      file,
      src: previewUrl(id, file, true),
      colour: 'transparent',
      label: `${label(file)} · ${where}`,
      detail: u
        ? `${u.original} · ${u.w ?? '?'}×${u.h ?? '?'} · ${Math.round(u.bytes / 1024)} KB`
        : '',
    };
  }

  $effect(() => {
    summary = sheet
      ? {
          count: total,
          hasPublished,
          lead: lead
            ? { src: previewUrl(id, lead), label: label(lead) }
            : hasPublished
              ? { src: publishedUrl(id, published[0].frame), label: pad(published[0].frame) }
              : null,
          groups: groups.map((g) => ({
            title: g.title,
            images: g.files.slice(0, MAX).map((f) => previewUrl(id, f)),
          })),
          notEncoded,
        }
      : null;
  });

  async function load() {
    try {
      const [s, list] = await Promise.all([getSheet(id), getFramesList()]);
      sheet = s;
      meter = list.meter;
      lead = s.groups.lead;
      groups = s.groups.groups.map((g) => ({ title: g.title ?? '', files: [...g.files] }));
      error = '';
    } catch (e) {
      error = e.message;
    }
  }
  load();

  async function persist() {
    groups = groups.filter((g) => g.files.length);
    try {
      await saveGroups(id, {
        lead,
        groups: groups.map((g) => ({ title: g.title?.trim() || null, files: g.files })),
      });
    } catch (e) {
      say(e.message);
    }
    await load();
  }

  // --- Moving frames ------------------------------------------------------------------
  function take(file) {
    if (lead === file) lead = null;
    for (const g of groups) g.files = g.files.filter((f) => f !== file);
  }
  /** Put files into a target: 'lead', 'new', or { g, at }. Overflow goes to new groups. */
  function place(files, target) {
    for (const f of files) take(f);
    let rest = [...files];
    if (target === 'lead' && !hasPublished) {
      const old = lead;
      lead = rest.shift() ?? lead;
      if (old && old !== lead) rest.unshift(old);
    } else if (typeof target === 'object' && target) {
      const g = groups[target.g];
      if (g) {
        const room = MAX - g.files.length;
        const at = Math.min(target.at ?? g.files.length, g.files.length);
        g.files.splice(at, 0, ...rest.slice(0, Math.max(0, room)));
        if (rest.length > room) say(`A group holds ${MAX} frames; the rest went to a new group`);
        rest = rest.slice(Math.max(0, room));
      }
    }
    for (let i = 0; i < rest.length; i += MAX)
      groups.push({ title: '', files: rest.slice(i, i + MAX) });
  }

  function onDragOver(e, key) {
    e.preventDefault();
    over = key;
  }
  async function onDrop(e, target) {
    e.preventDefault();
    over = null;
    if (dragged) {
      const file = dragged;
      dragged = null;
      if (typeof target === 'object' && groups[target.g]?.files.includes(file)) {
        // reorder inside the group
        const g = groups[target.g];
        const from = g.files.indexOf(file);
        g.files.splice(from, 1);
        g.files.splice(Math.min(target.at ?? g.files.length, g.files.length), 0, file);
      } else if (typeof target === 'object' && groups[target.g]?.files.length >= MAX) {
        return say(`A group holds ${MAX} frames. Drag one out first.`);
      } else place([file], target);
      return persist();
    }
    if (e.dataTransfer?.files?.length) await addFiles([...e.dataTransfer.files], target);
  }

  async function addFiles(files, target = null) {
    busy += files.length;
    const added = [];
    let dup = 0;
    for (const file of files) {
      try {
        const r = await uploadFile(id, file);
        if (r.duplicate) dup++;
        else added.push(r.file);
      } catch (e) {
        say(`${file.name}: ${e.message}`);
      } finally {
        busy -= 1;
      }
    }
    if (dup) say(`${dup} file(s) were already dropped for this film`);
    await load(); // the server adds new files at the end, in fours
    if (added.length && target) {
      place(added, target);
      await persist();
    } else if (added.length) await persist();
  }

  async function remove(file) {
    try {
      await removeUpload(id, file);
      take(file);
      say(`Removed ${byFile.get(file)?.original ?? file}`);
      await persist();
    } catch (e) {
      say(e.message);
    }
  }

  function onTileKey(e, file, gi) {
    if ((e.key === '[' || e.key === ']') && gi !== null) {
      // Move to the previous or next group with room (or a new group at the end).
      e.preventDefault();
      const dir = e.key === '[' ? -1 : 1;
      let to = gi + dir;
      while (to >= 0 && to < groups.length && groups[to].files.length >= MAX) to += dir;
      place([file], to < 0 ? { g: 0, at: 0 } : to >= groups.length ? 'new' : { g: to });
      persist();
    } else if (e.key === 'Delete') {
      e.preventDefault();
      remove(file);
    }
  }

  // --- Encode ---------------------------------------------------------------------------
  async function encode() {
    encoding = { done: 0, total: sheet.encode.total * 2 };
    stopping = false;
    try {
      const job = await runAction(
        'encode-frames',
        { ids: [id] },
        () => {},
        (s) => s.progress && (encoding = { done: s.progress.done, total: s.progress.total }),
      );
      const r = job.result ?? {};
      if (job.state === 'failed') say(job.error ?? 'The encode failed');
      else if (r.refused) say(r.message);
      else if (r.stopped) say('Encode stopped. Start it again to resume.');
      else if (r.verify?.damaged) say(`${r.verify.damaged} encoded file(s) are damaged`);
      else say('Frames encoded and verified');
    } catch (e) {
      say(e.message);
    } finally {
      encoding = null;
      stopping = false;
      await load();
    }
  }
  async function stop() {
    stopping = true;
    try {
      await stopEncode();
    } catch (e) {
      say(e.message);
    }
  }

  // --- Preview and compare --------------------------------------------------------------
  // Dialogs take the focus while open and give it back to what opened them.
  let opener = null;
  function remember(el) {
    opener = el ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }
  function giveBack() {
    const el = opener;
    opener = null;
    if (el?.isConnected) setTimeout(() => el.focus(), 0);
  }
  function closeDialogs() {
    lightbox = null;
    compare = null;
    giveBack();
  }
  /** @param {HTMLElement} node */
  function takeFocus(node) {
    node.focus();
  }
  function open(file, el) {
    remember(el);
    const i = frames.findIndex((f) => f.file === file);
    lightbox = i >= 0 ? i : null;
  }
  function openPublished(frame, el) {
    remember(el);
    lightbox = published.findIndex((f) => f.frame === frame);
  }
  function openCompare(p, el) {
    remember(el);
    compare = p;
  }
  function onKey(e) {
    if (lightbox === null && !compare) return;
    if (e.key === 'Escape') {
      closeDialogs();
    } else if (lightbox !== null && e.key === 'ArrowRight')
      lightbox = Math.min(frames.length - 1, lightbox + 1);
    else if (lightbox !== null && e.key === 'ArrowLeft') lightbox = Math.max(0, lightbox - 1);
  }
  const side = (name) =>
    name.startsWith('#')
      ? {
          src: publishedUrl(id, Number(name.slice(1)), true),
          label: `Published ${pad(Number(name.slice(1)))}`,
        }
      : {
          src: previewUrl(id, name, true),
          label: `${label(name)} · ${byFile.get(name)?.original}`,
        };
</script>

<svelte:window onkeydown={onKey} />

{#if error}<p class="error">{error}</p>{/if}
{#if sheet}
  <div class="card meter" data-testid="meter">
    {#if meter}
      {@const share = (meter.stills + meter.waiting) / meter.limit}
      <span
        ><b>Frame host</b>
        {mb(meter.stills)} MB +
        <b class="accent">{mb(meter.waiting)} MB{meter.estimated ? ' (estimate)' : ''}</b>
        waiting = {Math.round(share * 100)}% of 1 GB</span
      >
      <span class="faint"
        >warns above {Math.round(meter.warnAt * 100)}%{meter.pack != null
          ? ` · repository ${mb(meter.pack)} MB`
          : ''}</span
      >
      <div class="bar" aria-hidden="true">
        <i style="width:{Math.min(100, (meter.stills / meter.limit) * 100)}%"></i><i
          class="new"
          style="width:{Math.max(0.3, (meter.waiting / meter.limit) * 100)}%"
        ></i>
      </div>
    {/if}
    <div class="checks">
      {#if meter?.warn}<span class="chip bad">The frame host is above 85% of 1 GB</span>{/if}
      {#if meter?.packWarn}<span class="chip bad">The repository is above 85% of 1 GB</span>{/if}
      {#each sheet.warnings.near as p (p.a + p.b)}
        <span class="chip warn"
          >{p.published
            ? `${label(p.a)} looks like published ${pad(Number(p.b.slice(1)))}`
            : `${label(p.a)} and ${label(p.b)} look almost the same`}</span
        >
        <button class="btn small" onclick={(e) => openCompare(p, e.currentTarget)}>Compare</button>
      {/each}
      {#each sheet.warnings.aspect as a (a.file)}
        <span class="chip warn"
          >{label(a.file)} is {a.ratio}:1, {a.typical
            ? `the others are about ${a.typical}:1`
            : a.why}</span
        >
      {/each}
      {#if sheet.warnings.small.length}
        <span class="chip"
          >{sheet.warnings.small.length} frame(s) under 1280 px wide (kept, never upscaled)</span
        >
      {/if}
      {#each sheet.warnings.unreadable as u (u.file)}
        <span class="chip bad">{byFile.get(u.file)?.original}: cannot be read</span>
      {/each}
      {#each sheet.plan?.notes ?? [] as n (n)}<span class="chip warn">{n}</span>{/each}
      {#each (sheet.plan?.problems ?? []).filter((p) => !/not encoded/.test(p)) as p (p)}
        <span class="chip bad">{p}</span>
      {/each}
    </div>
  </div>

  <div
    class="drop-line"
    class:over={over === 'line'}
    role="region"
    aria-label="Drop images"
    ondragover={(e) => onDragOver(e, 'line')}
    ondragleave={() => (over = null)}
    ondrop={(e) => onDrop(e, null)}
  >
    <span
      >{busy ? `Checking ${busy} file(s)…` : 'Drop images here, or straight onto a group.'}
      <span class="faint">PNG, JPG, WebP, TIFF, BMP</span></span
    >
    <input
      bind:this={fileInput}
      type="file"
      multiple
      accept=".png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp"
      hidden
      data-testid="file-input"
      onchange={(e) => {
        addFiles([...e.currentTarget.files]);
        e.currentTarget.value = '';
      }}
    />
    <button class="btn small" onclick={() => fileInput.click()}>Choose files</button>
  </div>

  {#if total}
    <div class="encode" data-testid="encode">
      {#if encoding}
        <span
          >Encoding {encoding.done} of {encoding.total}{stopping
            ? ', stopping after the files in progress'
            : ''}</span
        >
        <progress max={encoding.total} value={encoding.done}></progress>
        <button class="btn small" onclick={stop} disabled={stopping}>Stop</button>
      {:else if notEncoded}
        <span
          >{sheet.encode.full} of {sheet.encode.total} frames encoded. Encoding makes the AVIF files the
          release will publish; it can stop and resume.</span
        >
        <button class="btn small primary" onclick={encode}>Encode now</button>
      {:else}
        <span class="chip ok">All {sheet.encode.total} frames encoded and ready</span>
      {/if}
    </div>
  {/if}

  {#if hasPublished}
    <details class="published" open={published.length <= 24}>
      <summary
        >{published.length} frames already published (001 to {pad(nextFrame - 1)}). New frames
        continue from {pad(nextFrame)}; the lead stays 001.</summary
      >
      <div class="pub-strip">
        {#each published as f (f.frame)}
          <button
            class="pub"
            onclick={(e) => openPublished(f.frame, e.currentTarget)}
            aria-label="Frame {pad(f.frame)}"
          >
            <img
              src={publishedUrl(id, f.frame)}
              style="background:#{f.colour}"
              alt=""
              loading="lazy"
            />
            <span>{pad(f.frame)}</span>
          </button>
        {/each}
      </div>
    </details>
  {:else}
    <div
      class="lead-block"
      class:over={over === 'lead'}
      role="region"
      aria-label="Lead frame"
      ondragover={(e) => onDragOver(e, 'lead')}
      ondragleave={() => (over = null)}
      ondrop={(e) => onDrop(e, 'lead')}
    >
      {#if lead}
        <button
          class="lead-img"
          onclick={(e) => open(lead, e.currentTarget)}
          aria-label="Preview the lead frame"
        >
          <img src={previewUrl(id, lead)} alt="Lead frame" />
        </button>
        <div class="cap"><span class="chip ok">Lead · {label(lead)}</span></div>
        <span class="note">The cover of the film page. Star another frame to replace it.</span>
      {:else}
        <div class="slot lead-slot">
          Drop the lead frame here, or star a frame below. Without a lead, frame 001 is the first of
          the first group.
        </div>
      {/if}
    </div>
  {/if}

  <div class="groups">
    {#each groups as g, gi (gi)}
      <div
        class="group"
        class:over={over === gi}
        role="group"
        aria-label="Group {gi + 1}"
        data-testid="group"
        ondragover={(e) => onDragOver(e, gi)}
        ondragleave={(e) => !e.currentTarget.contains(e.relatedTarget) && (over = null)}
        ondrop={(e) => onDrop(e, { g: gi })}
      >
        <div class="group-head">
          <span class="chip">Group {gi + 1}</span>
          <input
            bind:value={g.title}
            placeholder="Scene title (optional)"
            aria-label="Scene title of group {gi + 1}"
            maxlength="280"
            onchange={persist}
          />
        </div>
        <div class="quad" role="list">
          {#each g.files as file, k (file)}
            <div
              class="tile"
              class:dragging={dragged === file}
              draggable="true"
              role="listitem"
              ondragstart={(e) => {
                dragged = file;
                e.dataTransfer.effectAllowed = 'move';
              }}
              ondragend={() => (dragged = null)}
              ondragover={(e) => onDragOver(e, gi)}
              ondrop={(e) => {
                e.stopPropagation();
                onDrop(e, { g: gi, at: k });
              }}
            >
              <button
                class="pick"
                aria-label="Frame {label(file)}, {byFile.get(file)
                  ?.original}. Enter to preview, [ and ] to move between groups, Delete to remove."
                onkeydown={(e) => onTileKey(e, file, gi)}
                onclick={(e) => open(file, e.currentTarget)}
              >
                <img src={previewUrl(id, file)} alt="" loading="lazy" />
              </button>
              <span class="n">{label(file)}</span>
              {#if !hasPublished}
                <button
                  class="star"
                  title="Make lead"
                  aria-label="Make lead"
                  onclick={(e) => {
                    e.stopPropagation();
                    place([file], 'lead');
                    persist();
                  }}>&#9733;</button
                >
              {/if}
              <button
                class="del"
                title="Remove"
                aria-label="Remove this frame"
                onclick={(e) => {
                  e.stopPropagation();
                  remove(file);
                }}>&times;</button
              >
              {#if tileWarn[file]}<span class="w">{tileWarn[file]}</span>{/if}
            </div>
          {/each}
          {#each Array(Math.max(0, MAX - g.files.length)) as _, k (k)}
            <div class="slot">Drop here</div>
          {/each}
        </div>
      </div>
    {/each}
    {#if total}
      <button
        class="new-group"
        class:over={over === 'new'}
        ondragover={(e) => onDragOver(e, 'new')}
        ondragleave={() => (over = null)}
        ondrop={(e) => onDrop(e, 'new')}
        onclick={() => fileInput.click()}
        >+ New group<br /><small>drop frames or files here</small></button
      >
    {/if}
  </div>
{:else if !error}
  <p class="muted">Loading the frame sheet…</p>
{/if}

{#if lightbox !== null && frames[lightbox]}
  {@const f = frames[lightbox]}
  <div class="modal" role="dialog" aria-modal="true" aria-label="Frame preview">
    <div class="box" tabindex="-1" use:takeFocus>
      <img class="big" src={f.src} style="background:{f.colour}" alt="" />
      <div class="bar3">
        <span><b>{f.label}</b> · <span class="muted">{f.detail}</span></span>
        <span class="btns">
          <button class="btn" onclick={() => (lightbox = Math.max(0, lightbox - 1))}
            >&larr; Previous</button
          >
          <button class="btn" onclick={() => (lightbox = Math.min(frames.length - 1, lightbox + 1))}
            >Next &rarr;</button
          >
          <button class="btn" onclick={closeDialogs}>Close <kbd>Esc</kbd></button>
        </span>
      </div>
    </div>
  </div>
{/if}

{#if compare}
  {@const a = side(compare.a)}
  {@const b = side(compare.b)}
  {@const drop = compare.published ? compare.a : compare.b}
  <div class="modal" role="dialog" aria-modal="true" aria-label="Compare frames">
    <div class="box" tabindex="-1" use:takeFocus>
      <h2>These two frames look almost the same</h2>
      <div class="cmp">
        <figure>
          <img src={a.src} alt="" />
          <figcaption>{a.label}</figcaption>
        </figure>
        <figure>
          <img src={b.src} alt="" />
          <figcaption>{b.label}</figcaption>
        </figure>
      </div>
      <div class="bar3 end">
        <button class="btn" onclick={closeDialogs}>Keep both</button>
        <button
          class="btn danger"
          onclick={() => {
            remove(drop);
            compare = null;
            opener = null;
          }}>Remove {label(drop)}</button
        >
      </div>
    </div>
  </div>
{/if}

<style>
  .error {
    color: var(--bad);
  }
  .accent {
    color: var(--accent);
  }
  .meter {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 0.4rem 1.2rem;
    align-items: center;
  }
  .bar {
    grid-column: 1 / -1;
    height: 10px;
    border-radius: 99px;
    background: var(--border);
    overflow: hidden;
    display: flex;
  }
  .bar i {
    display: block;
    height: 100%;
    background: var(--ink-muted);
  }
  .bar i.new {
    background: var(--accent);
  }
  .checks {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
    grid-column: 1 / -1;
    align-items: center;
  }
  .checks:empty {
    display: none;
  }
  .chip.bad {
    color: var(--bad);
    border-color: color-mix(in srgb, var(--bad) 55%, transparent);
    white-space: normal;
  }
  .chip.warn {
    white-space: normal;
  }
  .btn.danger {
    color: var(--bad);
    border-color: color-mix(in srgb, var(--bad) 55%, transparent);
  }
  .drop-line {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    margin: 1rem 0;
    padding: 0.8rem 1rem;
    border: 2px dashed var(--border-strong);
    border-radius: 12px;
    color: var(--ink-muted);
  }
  .drop-line.over,
  .new-group.over {
    border-color: var(--accent);
  }
  .encode {
    display: flex;
    gap: 0.8rem;
    align-items: center;
    flex-wrap: wrap;
    margin: 0 0 1rem;
    font-size: 0.92rem;
    color: var(--ink-muted);
  }
  .encode progress {
    flex: 1;
    min-width: 160px;
    accent-color: var(--accent);
  }
  .published {
    margin-bottom: 1rem;
  }
  .published summary {
    cursor: pointer;
    color: var(--ink-muted);
  }
  .pub-strip {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
    gap: 0.35rem;
    margin-top: 0.6rem;
  }
  .pub {
    position: relative;
    opacity: 0.55;
    border: 0;
    padding: 0;
    background: none;
    cursor: zoom-in;
  }
  .pub:hover,
  .pub:focus-visible {
    opacity: 0.9;
  }
  .pub img {
    width: 100%;
    aspect-ratio: 2.4 / 1;
    object-fit: cover;
    border-radius: 4px;
    display: block;
  }
  .pub span {
    position: absolute;
    top: 2px;
    left: 3px;
    font: 600 0.62rem var(--font-mono);
    color: #fff;
    text-shadow: 0 1px 2px #000;
  }
  .lead-block {
    position: relative;
    border-radius: 14px;
    overflow: hidden;
    border: 2px solid var(--accent);
    background: var(--bg-raised);
    margin-bottom: 1.2rem;
  }
  .lead-block.over {
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 30%, transparent);
  }
  .lead-img {
    border: 0;
    padding: 0;
    display: block;
    width: 100%;
    cursor: zoom-in;
    background: #000;
  }
  .lead-img img {
    width: 100%;
    aspect-ratio: 2.4 / 1;
    object-fit: contain;
    display: block;
  }
  .cap {
    position: absolute;
    left: 0.8rem;
    top: 0.8rem;
  }
  .cap .chip {
    background: var(--bg);
  }
  .note {
    position: absolute;
    right: 0.8rem;
    bottom: 0.7rem;
    font-size: 0.8rem;
    color: #fff;
    text-shadow: 0 1px 3px #000;
  }
  .lead-slot {
    aspect-ratio: auto;
    min-height: 140px;
    padding: 1rem;
    text-align: center;
    border: 0;
  }
  .groups {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 1rem;
  }
  .group {
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 0.8rem;
    background: var(--bg-panel);
    display: grid;
    gap: 0.6rem;
    align-content: start;
    transition:
      border-color 0.15s,
      background 0.15s;
  }
  .group.over {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 6%, var(--bg-panel));
  }
  .group-head {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }
  .group-head input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    font: 600 1.05rem var(--font-display);
    border-bottom: 1px solid var(--border);
    padding: 0.1rem 0;
  }
  .group-head input:focus {
    outline: none;
    border-bottom-color: var(--accent);
  }
  .quad {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.45rem;
  }
  .slot {
    aspect-ratio: 2.4 / 1;
    border: 1px dashed var(--border-strong);
    border-radius: 8px;
    display: grid;
    place-items: center;
    color: var(--ink-faint);
    font-size: 0.75rem;
  }
  .tile {
    position: relative;
    border-radius: 8px;
    overflow: hidden;
    cursor: grab;
    background: #000;
    border: 2px solid transparent;
  }
  .tile:focus-within {
    border-color: var(--accent);
  }
  .pick {
    border: 0;
    padding: 0;
    margin: 0;
    background: none;
    display: block;
    width: 100%;
    cursor: zoom-in;
  }
  .pick:focus-visible {
    outline: none;
  }
  .box:focus {
    outline: none;
  }
  .tile.dragging {
    opacity: 0.35;
  }
  .tile img {
    width: 100%;
    aspect-ratio: 2.4 / 1;
    object-fit: contain;
    display: block;
    cursor: zoom-in;
  }
  .n {
    position: absolute;
    top: 4px;
    left: 4px;
    font: 600 0.68rem var(--font-mono);
    background: rgb(0 0 0 / 0.6);
    color: #fff;
    padding: 0 0.35em;
    border-radius: 3px;
  }
  .star,
  .del {
    position: absolute;
    top: 2px;
    border: 0;
    background: rgb(0 0 0 / 0.55);
    color: #fff;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.85rem;
    padding: 0.05rem 0.35rem;
  }
  .star {
    right: 30px;
  }
  .del {
    right: 2px;
  }
  .star:hover,
  .del:hover {
    background: var(--accent);
  }
  .w {
    position: absolute;
    left: 4px;
    bottom: 4px;
    right: 4px;
    background: var(--warn);
    color: var(--on-warn);
    font-size: 0.66rem;
    font-weight: 600;
    border-radius: 5px;
    padding: 0.05rem 0.35rem;
  }
  .new-group {
    border: 2px dashed var(--border-strong);
    border-radius: 14px;
    background: none;
    color: var(--ink-muted);
    cursor: pointer;
    min-height: 120px;
    font-size: 0.95rem;
  }
  .modal {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: grid;
    place-items: center;
    background: rgb(0 0 0 / 0.78);
    padding: 2rem;
  }
  .box {
    background: var(--bg-panel);
    border: 1px solid var(--border-strong);
    border-radius: 16px;
    padding: 1.1rem;
    max-width: 1200px;
    width: 100%;
    display: grid;
    gap: 0.8rem;
  }
  .box h2 {
    font-size: 1.3rem;
  }
  .big {
    width: 100%;
    max-height: 72vh;
    object-fit: contain;
    background: #000;
    border-radius: 10px;
  }
  .bar3 {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    flex-wrap: wrap;
  }
  .bar3.end {
    justify-content: flex-end;
  }
  .btns {
    display: flex;
    gap: 0.5rem;
  }
  .cmp {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.8rem;
  }
  .cmp figure {
    margin: 0;
    display: grid;
    gap: 0.35rem;
  }
  .cmp img {
    width: 100%;
    aspect-ratio: 2.4 / 1;
    object-fit: contain;
    background: #000;
    border-radius: 8px;
  }
  @media (max-width: 760px) {
    .groups,
    .cmp {
      grid-template-columns: 1fr;
    }
    .drop-line {
      flex-direction: column;
      align-items: flex-start;
    }
  }
</style>
