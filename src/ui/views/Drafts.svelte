<script>
  import Poster from '../components/Poster.svelte';
  import EmptyState from '../components/EmptyState.svelte';
  import { deleteDraft, getBackups, getDrafts, previewDrafts, runAction } from '../lib/api.js';
  import { ALL_KEYS, fmtScore, totals } from '../lib/scores.js';
  import { say } from '../lib/toast.svelte.js';

  const KEY = 'drxdesk.drafts.view';
  const KIND = { add: 'New film', rerate: 'Re-rate', edit: 'Edit' };
  let view = $state(readView());
  let drafts = $state([]);
  let loaded = $state(false);
  let loadError = $state('');
  let selected = $state(null);
  let last = $state(null);
  let showApplied = $state(false);
  let dialog = $state(null); // { preview, ids, force }
  let working = $state('');

  function readView() {
    try {
      return localStorage.getItem(KEY) === 'list' ? 'list' : 'cards';
    } catch {
      return 'cards';
    }
  }
  function setView(v) {
    view = v;
    try {
      localStorage.setItem(KEY, v);
    } catch {
      // storage blocked: the choice lasts for this page only
    }
  }

  async function load() {
    try {
      const [d, b] = await Promise.all([getDrafts(), getBackups()]);
      drafts = d.drafts.sort((a, b2) => b2.updatedAt - a.updatedAt);
      last = b.last;
      if (!selected || !drafts.some((x) => x.id === selected)) selected = open[0]?.id ?? null;
      loadError = '';
    } catch (e) {
      loadError = e.message;
    } finally {
      loaded = true;
    }
  }
  load();

  let open = $derived(drafts.filter((d) => d.status !== 'applied'));
  let applied = $derived(drafts.filter((d) => d.status === 'applied'));
  let ready = $derived(drafts.filter((d) => d.status === 'ready'));
  let sel = $derived(drafts.find((d) => d.id === selected) ?? null);

  const overall = (d) => totals(d.scores).overall;
  const date = (ms) =>
    new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const rowLine = (r) => JSON.stringify(r);

  async function remove(d) {
    if (!confirm(`Delete the draft for ${d.title}?`)) return;
    try {
      await deleteDraft(d.id);
      say('Draft deleted');
      await load();
    } catch (e) {
      say(e.message);
    }
  }

  async function openApply() {
    if (!ready.length) return;
    working = 'Checking…';
    try {
      const ids = ready.map((d) => d.id).reverse(); // oldest first, the order they were made
      dialog = { preview: await previewDrafts(ids), ids, force: false };
    } catch (e) {
      say(e.message);
    } finally {
      working = '';
    }
  }

  async function confirmApply() {
    const { ids, preview, force } = dialog;
    working = 'Applying…';
    try {
      const job = await runAction('apply-drafts', {
        ids,
        expectHash: preview.hash,
        force: force || preview.changedSinceDraft.length > 0,
      });
      const r = job.result;
      if (job.state !== 'done') say(job.error ?? 'The apply did not finish');
      else if (r?.ok) {
        say(
          r.changes.length
            ? `Applied ${r.changes.length} change${r.changes.length > 1 ? 's' : ''}; backup kept`
            : 'Already applied; nothing to write',
        );
        dialog = null;
      } else if (r?.code === 'changed') dialog = { ...dialog, force: true, changedNow: r.message };
      else say(r?.message ?? 'Refused');
      await load();
    } catch (e) {
      say(e.message);
    } finally {
      working = '';
    }
  }

  async function undo() {
    if (!confirm('Restore the ratings file from before the last apply?')) return;
    working = 'Undoing…';
    try {
      const job = await runAction('undo-apply');
      const r = job.result;
      say(
        job.state === 'done' && r?.ok
          ? 'Restored the ratings file; those drafts are ready again'
          : (r?.message ?? job.error ?? 'Undo failed'),
      );
      await load();
    } catch (e) {
      say(e.message);
    } finally {
      working = '';
    }
  }
</script>

<section aria-labelledby="drafts-h">
  <h1 id="drafts-h">Drafts</h1>
  <p class="lede">Ready drafts go into the ratings file together, with a backup first.</p>
  <div class="bar">
    <div class="acts">
      <button class="btn primary big" onclick={openApply} disabled={!ready.length || !!working}>
        Apply {ready.length || ''} ready draft{ready.length === 1 ? '' : 's'}
      </button>
      <button class="btn big" onclick={undo} disabled={!last || last.undone || !!working}
        >Undo last apply</button
      >
      {#if working}<span class="muted">{working}</span>{/if}
    </div>
    <div class="toggle" role="group" aria-label="View">
      <button aria-pressed={view === 'cards'} onclick={() => setView('cards')}>Cards</button>
      <button aria-pressed={view === 'list'} onclick={() => setView('list')}>List</button>
    </div>
  </div>
  {#if last}
    <p class="muted last">
      Last apply: {date(last.at)}, {last.drafts.length} draft{last.drafts.length === 1
        ? ''
        : 's'}{last.undone ? ' (undone)' : ''}. Backup
      <span class="mono">{last.backup}</span>.
    </p>
  {/if}

  {#if loadError}
    <EmptyState title="Drafts could not be loaded" text={loadError}>
      <button class="btn" onclick={load}>Try again</button>
    </EmptyState>
  {:else if loaded && !open.length}
    <EmptyState
      title="No drafts waiting"
      text="Saved films wait here until you apply them to the ratings file."
    >
      <a class="btn primary" href="#/new">Rate a new film</a>
    </EmptyState>
  {:else if view === 'cards'}
    <div class="cards">
      {#each open as d (d.id)}
        <div class="dcard" class:sel={d.id === selected}>
          <Poster path={d.film?.poster} size="w154" />
          <div>
            <span class="chip {d.status === 'ready' ? 'ok' : ''}">{d.status}</span>
            <span class="chip">{KIND[d.kind]}</span>
            <b>{d.title}</b><small class="muted">{d.year}</small>
            <div class="ov">
              {overall(d)}{#if d.base?.row && d.kind === 'rerate'}
                <small class="faint">was {totals(d.base.row.scores).overall}</small>{/if}
            </div>
          </div>
          <div class="cacts">
            <button class="btn" onclick={() => (selected = d.id)}>Changes</button>
            <a class="btn" href="#/new?draft={d.id}">Open</a>
            <button class="btn" onclick={() => remove(d)}>Delete</button>
          </div>
        </div>
      {/each}
    </div>
  {:else}
    <div class="card">
      <table class="list">
        <thead
          ><tr
            ><th>Film</th><th>Kind</th><th>Status</th><th>Overall</th><th>Updated</th><th></th></tr
          ></thead
        >
        <tbody>
          {#each open as d (d.id)}
            <tr class:sel={d.id === selected} onclick={() => (selected = d.id)}>
              <td class="film"
                ><span class="mini"><Poster path={d.film?.poster} size="w92" /></span><b
                  >{d.title}</b
                > <span class="muted">({d.year})</span></td
              >
              <td><span class="chip">{KIND[d.kind]}</span></td>
              <td><span class="chip {d.status === 'ready' ? 'ok' : ''}">{d.status}</span></td>
              <td class="ovc">{overall(d)}</td>
              <td class="muted">{date(d.updatedAt)}</td>
              <td class="row-acts"
                ><a class="btn" href="#/new?draft={d.id}">Open</a><button
                  class="btn"
                  onclick={() => remove(d)}>Delete</button
                ></td
              >
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  {#if sel}
    <div class="card diff" aria-label="Changes">
      <h2>{KIND[sel.kind]}: {sel.title}</h2>
      {#if sel.kind === 'rerate' && sel.base?.row}
        <div class="grid10">
          {#each ALL_KEYS as c (c.key)}<div class="h">{c.short}</div>{/each}
          {#each sel.base.row.scores as v, i (i)}<div class="o">
              {v === sel.scores[i] ? '' : v}
            </div>{/each}
          {#each sel.scores as v, i (i)}<div
              class="n {i < 5 ? 'ct' : 'fm'}"
              class:ch={v !== sel.base.row.scores[i]}
            >
              {v ?? '_'}
            </div>{/each}
        </div>
        <p class="muted">
          Overall {totals(sel.base.row.scores).overall} → <b>{overall(sel)}</b>. The row keeps its
          place.
        </p>
      {:else if sel.kind === 'edit' && sel.base?.row}
        <pre class="line"><span class="del">- {rowLine(sel.base.row)}</span>
<span class="add"
            >+ {rowLine({
              ...sel.base.row,
              title: sel.title,
              year: sel.year,
              tmdbId: sel.tmdbId,
            })}</span
          ></pre>
      {:else}
        <pre class="line"><span class="add"
            >+ {rowLine({
              title: sel.title,
              year: sel.year,
              tmdbId: sel.tmdbId,
              scores: sel.scores,
            })}</span
          ></pre>
        <p class="muted">A new line at the end of the ratings file.</p>
      {/if}
    </div>
  {/if}

  {#if applied.length}
    <button class="link" onclick={() => (showApplied = !showApplied)}
      >{showApplied ? 'Hide' : 'Show'}
      {applied.length} applied draft{applied.length === 1 ? '' : 's'}</button
    >
    {#if showApplied}
      <ul class="applied">
        {#each applied as d (d.id)}<li>
            {KIND[d.kind]}: {d.title} ({d.year}) · applied {date(d.appliedAt)}{d.releasedAt
              ? ` · released ${date(d.releasedAt)}`
              : ' · not released yet'}
          </li>{/each}
      </ul>
    {/if}
  {/if}
</section>

{#if dialog}
  <div class="scrim" role="presentation"></div>
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="apply-h">
    <h2 id="apply-h">Apply to the ratings file</h2>
    {#if dialog.changedNow || dialog.preview.changedSinceDraft.length}
      <p class="warn">
        ratings.json changed on disk since {dialog.changedNow
          ? 'you opened this'
          : 'these drafts were made'} (an edit by hand?). The rows below were checked against the current
        file. Apply anyway?
      </p>
    {/if}
    {#if dialog.preview.blocked.length}
      <ul class="blocked">
        {#each dialog.preview.blocked as b, i (i)}<li>{b.message}</li>{/each}
      </ul>
      <p class="muted">Fix or delete the blocked drafts, then apply again.</p>
    {/if}
    <ul class="changes">
      {#each dialog.preview.changes as c (c.draftId)}
        <li>
          <b>{KIND[c.kind]}</b> line {c.line}: {c.after.title} ({c.after.year})
          {#if c.kind === 'rerate'}· {fmtScore(totals(c.before.scores).value)} → {fmtScore(
              totals(c.after.scores).value,
            )}{/if}
          {#if c.kind === 'edit' && c.before.title !== c.after.title}· was “{c.before.title}”{/if}
        </li>
      {/each}
      {#each dialog.preview.noops as id (id)}<li class="muted">
          {drafts.find((d) => d.id === id)?.title}: already in the file
        </li>{/each}
    </ul>
    <div class="dacts">
      <button class="btn big" onclick={() => (dialog = null)}>Cancel</button>
      <button
        class="btn primary big"
        onclick={confirmApply}
        disabled={!!working ||
          dialog.preview.blocked.length > 0 ||
          (!dialog.preview.changes.length && !dialog.preview.noops.length)}
      >
        {working ||
          (dialog.force || dialog.preview.changedSinceDraft.length ? 'Apply anyway' : 'Apply')}
      </button>
    </div>
  </div>
{/if}

<style>
  .bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    margin-bottom: 0.6rem;
    flex-wrap: wrap;
  }
  .acts {
    display: flex;
    gap: 0.6rem;
    align-items: center;
  }
  .last {
    font-size: 0.85rem;
    margin: 0 0 1.2rem;
  }
  .toggle {
    display: inline-flex;
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    padding: 3px;
    gap: 3px;
  }
  .toggle button {
    border: 0;
    background: none;
    padding: 0.35rem 0.9rem;
    border-radius: 7px;
    cursor: pointer;
    color: var(--ink-muted);
  }
  .toggle button[aria-pressed='true'] {
    background: var(--accent);
    color: var(--bg);
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: 1rem;
  }
  .dcard {
    display: grid;
    grid-template-columns: 70px 1fr;
    gap: 0.8rem;
    background: var(--bg-panel);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 0.8rem;
  }
  .dcard.sel {
    border-color: var(--accent);
  }
  .dcard b {
    font: 600 1.05rem/1.2 var(--font-display);
    display: block;
    margin-top: 0.35rem;
  }
  .ov {
    font: 600 1.6rem var(--font-numeral);
    color: var(--accent);
  }
  .ov small {
    font-size: 0.8rem;
  }
  .cacts {
    grid-column: 1 / -1;
    display: flex;
    gap: 0.4rem;
  }
  .cacts .btn,
  .row-acts .btn {
    padding: 0.3em 0.65em;
    font-size: 0.86em;
  }
  table.list {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.92rem;
  }
  .list th {
    text-align: left;
    font-size: 0.7rem;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--ink-faint);
    padding: 0 0.6rem 0.5rem;
    border-bottom: 1px solid var(--border-strong);
  }
  .list td {
    padding: 0.55rem 0.6rem;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }
  .list tbody tr {
    cursor: pointer;
  }
  .list tr.sel td {
    background: var(--bg-raised);
  }
  .film {
    display: flex;
    align-items: center;
    gap: 0.6rem;
  }
  .film b {
    font: 600 1.02rem var(--font-display);
  }
  .mini {
    width: 30px;
    flex: none;
  }
  .ovc {
    font: 600 1.2rem var(--font-numeral);
    color: var(--accent);
  }
  .row-acts {
    display: flex;
    gap: 0.4rem;
    justify-content: flex-end;
  }
  .diff {
    margin-top: 1.2rem;
  }
  .diff h2 {
    font-size: 1.2rem;
    margin-bottom: 0.8rem;
  }
  .grid10 {
    display: grid;
    /* minmax(0, 1fr): columns may shrink below their label width on phones */
    grid-template-columns: repeat(10, minmax(0, 1fr));
    gap: 0.4rem;
    text-align: center;
  }
  .grid10 .h {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.68rem;
    color: var(--ink-muted);
  }
  .grid10 .o {
    font: 1rem var(--font-numeral);
    color: var(--ink-faint);
    text-decoration: line-through;
    min-height: 1.4em;
  }
  .grid10 .n {
    font: 600 1.3rem var(--font-numeral);
  }
  .grid10 .ct {
    color: var(--content-c);
  }
  .grid10 .fm {
    color: var(--form-c);
  }
  .grid10 .ch {
    text-decoration: underline;
  }
  pre.line {
    font: 0.82rem/1.5 var(--font-mono);
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 0.7rem 0.9rem;
    overflow-x: auto;
    margin: 0;
  }
  .add {
    color: var(--ok);
  }
  .del {
    color: var(--bad);
  }
  .link {
    margin-top: 1.4rem;
    border: 0;
    background: none;
    color: var(--ink-muted);
    text-decoration: underline;
    cursor: pointer;
    padding: 0;
  }
  .applied {
    color: var(--ink-muted);
    font-size: 0.9rem;
  }
  .scrim {
    position: fixed;
    inset: 0;
    background: rgb(0 0 0 / 0.55);
    z-index: 50;
  }
  .dialog {
    position: fixed;
    top: 12vh;
    left: 50%;
    transform: translateX(-50%);
    width: min(640px, 94vw);
    max-height: 76vh;
    overflow: auto;
    background: var(--bg-panel);
    border: 1px solid var(--border-strong);
    border-radius: 16px;
    padding: 1.2rem 1.3rem;
    z-index: 51;
    box-shadow: 0 24px 60px rgb(0 0 0 / 0.45);
  }
  .dialog h2 {
    font-size: 1.4rem;
    margin-bottom: 0.7rem;
  }
  .warn {
    border: 1px solid color-mix(in srgb, var(--warn) 55%, transparent);
    background: color-mix(in srgb, var(--warn) 8%, transparent);
    padding: 0.7rem 0.9rem;
    border-radius: 10px;
  }
  .blocked {
    color: var(--bad);
  }
  .changes {
    display: grid;
    gap: 0.35rem;
    padding-left: 1.1rem;
  }
  .dacts {
    display: flex;
    justify-content: flex-end;
    gap: 0.6rem;
    margin-top: 1rem;
  }
</style>
