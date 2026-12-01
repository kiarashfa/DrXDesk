<script>
  import Poster from '../components/Poster.svelte';
  import EmptyState from '../components/EmptyState.svelte';
  import { getFramesList, getHealth, getOverview } from '../lib/api.js';

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const LIMIT = 12;

  let data = $state(null);
  let error = $state('');
  let filter = $state('');
  let all = $state(false);

  let waitingFrames = $state([]);
  let rel = $state(null);
  getHealth().then(
    (h) => (rel = { release: h.release, lastRelease: h.lastRelease }),
    () => {},
  );

  getOverview().then(
    (d) => (data = d),
    (e) => (error = e.message),
  );
  getFramesList().then(
    (d) => (waitingFrames = d.pending),
    () => {},
  );

  let todo = $derived.by(() => {
    if (!data) return [];
    const f = filter.trim().toLowerCase();
    const list = f ? data.todo.filter((t) => t.title.toLowerCase().includes(f)) : data.todo;
    return all || f ? list : list.slice(0, LIMIT);
  });
  let waiting = $derived(data ? data.drafts.draft + data.drafts.ready : 0);
  const date = (ms) =>
    new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
</script>

<section aria-labelledby="home-h">
  <div class="head">
    <div>
      <h1 id="home-h">{greeting}, Dr. X</h1>
      <p class="lede">
        {#if data}{data.rated.toLocaleString()} films rated · {data.frames.toLocaleString()} frames published{:else}Rate
          films, add frames, release them to the site.{/if}
      </p>
    </div>
    <a class="btn primary big" href="#/new">Rate a new film</a>
  </div>
  {#if error}<p class="error">{error}</p>{/if}

  {#if data?.resume}
    {@const r = data.resume}
    <div class="resume">
      <Poster path={r.film?.poster} size="w92" cls="rp" />
      <div>
        <b>Continue where you left off</b><br />
        <span class="muted"
          >{r.title} ({r.year}): {r.scores.filter((v) => v !== null).length} of 10 parts scored</span
        >
      </div>
      <a class="btn primary" href="#/new?draft={r.id}">Continue</a>
    </div>
  {/if}

  <div class="stats">
    <a class="stat" href="#/drafts"
      ><small>Drafts waiting</small><b>{data ? waiting : '–'}</b><span
        >{data ? `${data.drafts.ready} ready to apply` : ''}</span
      ></a
    >
    <a class="stat" href="#/drafts"
      ><small>Last apply</small><b class="small"
        >{data?.lastApply ? date(data.lastApply.at) : '–'}</b
      ><span
        >{data?.lastApply
          ? `${data.lastApply.drafts.length} draft(s)${data.lastApply.undone ? ', undone' : ''}`
          : 'None yet'}</span
      ></a
    >
    <div class="stat">
      <small>Frames to do</small><b>{data ? data.todo.length : '–'}</b><span
        >Rated films without frames</span
      >
    </div>
    <a class="stat" href="#/release"
      ><small>{rel?.release ? 'Release' : 'Last release'}</small><b class="small"
        >{rel?.release ? 'Open' : rel?.lastRelease ? date(rel.lastRelease.closedAt) : '–'}</b
      ><span
        >{rel?.release
          ? 'Continue where it stopped'
          : rel?.lastRelease
            ? rel.lastRelease.status
            : 'None from this desk yet'}</span
      ></a
    >
  </div>

  {#if waitingFrames.length}
    <h2 class="sub">Frames waiting for a release</h2>
    <div class="waiting" data-testid="frames-waiting">
      {#each waitingFrames as w (w.id)}
        <a class="w" href="#/new?frames={w.id}">
          <b>{w.title ?? `TMDB ${w.id}`}</b>
          <small
            >{w.year ? `${w.year} · ` : ''}{w.files} frame{w.files > 1 ? 's' : ''} · {w.encode
              .full === w.encode.total && w.encode.thumb === w.encode.total
              ? 'encoded'
              : 'not encoded yet'}</small
          >
        </a>
      {/each}
    </div>
  {/if}

  <h2 class="sub">Frame to-do</h2>
  <p class="muted note">
    Only films you have rated that have no frames yet (not the whole archive), newest first.
  </p>
  {#if data && data.todo.length}
    <div class="todo-bar">
      <input
        bind:value={filter}
        placeholder="Filter by title"
        aria-label="Filter the frame to-do"
      />
      <span class="muted">{data.todo.length} films{filter ? `, ${todo.length} match` : ''}</span>
    </div>
    <div class="todo">
      {#each todo as t (t.id)}
        <div class="t">
          <Poster path={t.poster} size="w185" /><b>{t.title}</b><small>{t.year}</small>
          <a class="btn small add" href="#/new?frames={t.id}">Add frames</a>
        </div>
      {/each}
    </div>
    {#if !all && !filter && data.todo.length > LIMIT}
      <button class="btn more" onclick={() => (all = true)}>Show all {data.todo.length}</button>
    {/if}
  {:else if data}
    <EmptyState title="Nothing to do" text="Every rated film has frames." />
  {/if}
</section>

<style>
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    flex-wrap: wrap;
  }
  .head .lede {
    margin-bottom: 0;
  }
  .error {
    color: var(--bad);
  }
  .resume {
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 0.8rem 1rem;
    border-radius: 12px;
    border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    margin-top: 1.2rem;
  }
  .resume :global(.rp) {
    width: 38px;
  }
  .resume div {
    flex: 1;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 1rem;
    margin: 1.4rem 0 1.8rem;
  }
  .stat {
    display: grid;
    gap: 0.2rem;
    text-decoration: none;
    background: var(--bg-panel);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 1rem 1.1rem;
  }
  a.stat:hover {
    border-color: var(--accent);
  }
  .stat small {
    font-size: 0.72rem;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--ink-faint);
  }
  .stat b {
    font: 600 2rem var(--font-numeral);
    color: var(--accent);
    line-height: 1.1;
  }
  .stat b.small {
    font-size: 1.3rem;
    padding: 0.35rem 0;
  }
  .stat span {
    color: var(--ink-muted);
    font-size: 0.86rem;
  }
  .sub {
    font-size: 1.5rem;
  }
  .note {
    margin: 0.2rem 0 0.8rem;
  }
  .todo-bar {
    display: flex;
    gap: 1rem;
    align-items: center;
    margin-bottom: 1rem;
  }
  .todo-bar input {
    padding: 0.5rem 0.7rem;
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    background: var(--bg-raised);
    width: 260px;
  }
  .todo {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 1rem;
  }
  .t {
    display: grid;
    gap: 0.4rem;
    background: var(--bg-panel);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 0.5rem;
    align-content: start;
  }
  .t b {
    font: 600 0.98rem/1.2 var(--font-display);
  }
  .t small {
    color: var(--ink-muted);
  }
  .t .add {
    justify-self: start;
  }
  .waiting {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
  }
  .waiting .w {
    display: grid;
    gap: 0.15rem;
    padding: 0.6rem 0.9rem;
    border-radius: 12px;
    border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent);
    background: color-mix(in srgb, var(--accent) 6%, var(--bg-panel));
    text-decoration: none;
    color: inherit;
  }
  .waiting small {
    color: var(--ink-muted);
  }
  .more {
    margin-top: 1rem;
  }
  @media (max-width: 1100px) {
    .stats {
      grid-template-columns: repeat(2, 1fr);
    }
  }
</style>
