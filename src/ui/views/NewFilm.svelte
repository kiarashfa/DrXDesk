<script>
  import Poster from '../components/Poster.svelte';
  import ScoreInput from '../components/ScoreInput.svelte';
  import PostPreview from '../components/PostPreview.svelte';
  import Calibration from '../components/Calibration.svelte';
  import FrameSheet from '../components/FrameSheet.svelte';
  import {
    createDraft,
    getDrafts,
    getFilm,
    getRatings,
    searchFilms,
    updateDraft,
  } from '../lib/api.js';
  import { fmtScore, postKit, titleTag, totals } from '../lib/scores.js';
  import { copyText, say } from '../lib/toast.svelte.js';

  /** @type {{ params: URLSearchParams }} */
  let { params } = $props();

  const FLOWS = {
    new: {
      title: 'New film',
      lede: 'Nothing is written to the ratings until you apply the draft.',
      steps: [
        ['find', 'Find', 'Search TMDB'],
        ['score', 'Score', 'Ten parts'],
        ['frames', 'Frames', 'Optional'],
        ['save', 'Save', 'Draft and post'],
      ],
    },
    rerate: {
      title: 'Re-rate',
      lede: 'Change the parts you see differently now; the rest of the row stays.',
      steps: [
        ['find', 'Find', 'Rated film'],
        ['score', 'Score', 'Change parts'],
        ['frames', 'Frames', 'Optional'],
        ['save', 'Save', 'Draft'],
      ],
    },
    frames: {
      title: 'Add frames',
      lede: 'Frames go out with the next release. The ratings file is not touched.',
      steps: [
        ['find', 'Find', 'Rated film'],
        ['frames', 'Frames', 'Drop and group'],
        ['save', 'Save', 'Replies'],
      ],
    },
    fix: {
      title: 'Fix title or year',
      lede: 'A correction to how the film is listed in your ratings.',
      steps: [
        ['find', 'Find', 'Rated film'],
        ['fix', 'Fix', 'Title, year'],
        ['save', 'Save', 'Draft'],
      ],
    },
  };
  const EMPTY = () => Array(10).fill(null);

  let mode = $state('new');
  let step = $state('find');
  let q = $state('');
  let qYear = $state('');
  let results = $state(null);
  let page = $state(1);
  let searching = $state(false);
  let searchError = $state('');
  let picked = $state(null); // search result
  let info = $state(null); // { film, rated, frames, sameDirector }
  let looking = $state(false);
  let scores = $state(EMPTY());
  let previous = $state(null);
  let tag = $state('');
  let title = $state('');
  let year = $state(null);
  let draft = $state(null);
  let saved = $state('');
  let queue = $state(0);
  let rated = $state([]);
  let changeId = $state(false);
  let newId = $state('');
  let newInfo = $state(null);
  let idError = $state('');
  let busy = $state(false);
  let scoreInput = $state();
  let qInput = $state();
  let frameSummary = $state(null);

  let flow = $derived(FLOWS[mode]);
  let idx = $derived(flow.steps.findIndex((s) => s[0] === step));
  let isLast = $derived(idx === flow.steps.length - 1);
  let t = $derived(totals(scores));
  let filmId = $derived(info ? (info.rated?.ids?.[0] ?? info.film.tmdbId) : null);
  let canNext = $derived(
    step === 'find'
      ? !!info && !(info.rated && mode === 'new')
      : step === 'score'
        ? t.complete
        : step === 'fix'
          ? title.trim() !== '' && Number.isInteger(year) && (!changeId || (newInfo && !idError))
          : !busy,
  );

  getRatings().then(
    (r) => (rated = r.list),
    () => {},
  );

  // Open a draft from Home or Drafts: #/new?draft=<id>
  $effect(() => {
    const id = params.get('draft');
    if (id && id !== draft?.id) openDraft(id);
  });

  // Add frames from the Home to-do: #/new?frames=<tmdbId>
  $effect(() => {
    const id = Number(params.get('frames'));
    if (Number.isInteger(id) && id > 0 && !info) {
      loadFilm(id).then(() => info && startMode('frames'));
    }
  });

  async function openDraft(id) {
    try {
      const d = (await getDrafts()).drafts.find((x) => x.id === id);
      if (!d) return say('That draft is gone');
      draft = d;
      mode = d.kind === 'add' ? 'new' : d.kind === 'rerate' ? 'rerate' : 'fix';
      scores = d.scores.slice();
      tag = d.tag || titleTag(d.title);
      title = d.title;
      year = d.year;
      previous = d.base?.row?.scores ?? null;
      const ids = Array.isArray(d.base?.row?.tmdbId ?? d.tmdbId)
        ? (d.base?.row?.tmdbId ?? d.tmdbId)
        : [d.base?.row?.tmdbId ?? d.tmdbId];
      await loadFilm(ids[0]);
      if (mode === 'fix') {
        const moved = JSON.stringify(d.tmdbId) !== JSON.stringify(d.base?.row?.tmdbId);
        changeId = moved;
        newId = moved ? String(d.tmdbId) : '';
        if (moved) await checkId();
      }
      step = mode === 'fix' ? 'fix' : 'score';
    } catch (e) {
      say(e.message);
    }
  }

  async function search(p = 1) {
    if (!q.trim()) return;
    searching = true;
    searchError = '';
    try {
      const r = await searchFilms(q.trim(), qYear.trim(), p);
      results = p === 1 ? r : { ...r, results: [...results.results, ...r.results] };
      page = p;
    } catch (e) {
      searchError = e.message;
    } finally {
      searching = false;
    }
  }

  async function loadFilm(id) {
    looking = true;
    try {
      info = await getFilm(id);
    } catch (e) {
      info = null;
      say(e.message);
    } finally {
      looking = false;
    }
  }

  async function choose(r) {
    picked = r;
    mode = 'new';
    draft = null;
    previous = null;
    scores = EMPTY();
    await loadFilm(r.id);
    if (info) {
      title = info.film.title;
      year = info.film.year;
      tag = titleTag(info.film.title);
    }
  }

  function startMode(m) {
    mode = m;
    draft = null;
    const r = info.rated;
    title = r?.title ?? info.film.title;
    year = r?.year ?? info.film.year;
    tag = titleTag(info.film.title);
    if (m === 'frames') {
      step = 'frames';
    } else if (m === 'rerate') {
      scores = r.scores.slice();
      previous = r.scores.slice();
      step = 'score';
      setTimeout(() => scoreInput?.focus(0), 0);
    } else {
      changeId = false;
      newId = '';
      newInfo = null;
      idError = '';
      step = 'fix';
    }
  }

  // Autosave: the film being scored is a draft with status "draft".
  let timer;
  function autosave() {
    if (mode === 'fix' || mode === 'frames' || !info || (mode === 'new' && info.rated)) return;
    clearTimeout(timer);
    timer = setTimeout(saveNow, 500);
  }
  async function saveNow(status) {
    clearTimeout(timer);
    const body = { scores, tag, title, year, ...(status ? { status } : {}) };
    if (!draft) {
      const ids = info.rated?.ids ?? [info.film.tmdbId];
      draft = await createDraft({
        kind: mode === 'rerate' ? 'rerate' : 'add',
        tmdbId: mode === 'rerate' ? (ids.length > 1 ? ids : ids[0]) : info.film.tmdbId,
        of: ids[0],
        film: {
          poster: info.film.poster,
          directors: info.film.directors.map((d) => d.name),
          slug: info.film.slug,
        },
        ...body,
      });
    } else draft = await updateDraft(draft.id, body);
    saved = 'Autosaved';
  }

  async function checkId() {
    idError = '';
    newInfo = null;
    if (!/^[1-9]\d{0,9}$/.test(newId)) return void (idError = 'A TMDB id is a positive number');
    try {
      newInfo = await getFilm(Number(newId));
      if (newInfo.rated)
        idError = `Already rated on line ${newInfo.rated.line}: ${newInfo.rated.title} (${newInfo.rated.year})`;
    } catch (e) {
      idError = e.message;
    }
  }

  async function finish(next) {
    if (mode === 'frames') {
      say(
        frameSummary?.count
          ? `Frames kept for ${title}: they go out with the next release`
          : 'No frames added',
      );
      if (next) reset();
      else location.hash = '#/';
      return;
    }
    busy = true;
    try {
      if (mode === 'fix') {
        const r = info.rated;
        const ids = r.ids;
        await createDraft({
          kind: 'edit',
          of: ids[0],
          tmdbId: changeId ? Number(newId) : ids.length > 1 ? ids : ids[0],
          title: title.trim(),
          year,
          status: 'ready',
          film: {
            poster: info.film.poster,
            directors: info.film.directors.map((d) => d.name),
            slug: info.film.slug,
          },
        });
      } else await saveNow('ready');
      queue += 1;
      say(`Draft saved: ${title}`);
      if (next) reset();
      else location.hash = '#/drafts';
    } catch (e) {
      say(e.message);
    } finally {
      busy = false;
    }
  }

  function reset() {
    mode = 'new';
    step = 'find';
    info = null;
    picked = null;
    draft = null;
    scores = EMPTY();
    previous = null;
    results = null;
    q = '';
    qYear = '';
    saved = '';
    setTimeout(() => qInput?.focus(), 0);
  }

  function go(to) {
    step = to;
    window.scrollTo(0, 0);
    if (to === 'score') setTimeout(() => scoreInput?.focus(0), 0);
  }
  const back = () => idx > 0 && go(flow.steps[idx - 1][0]);
  const next = () => (isLast ? finish(false) : canNext && go(flow.steps[idx + 1][0]));

  let directors = $derived(info?.film.directors.map((d) => d.name) ?? []);
  let excludeIds = $derived(info ? (info.rated?.ids ?? [info.film.tmdbId]) : []);
  let oldSlug = $derived(info?.film.slug ?? '');
</script>

<section aria-labelledby="flow-h">
  <div class="head">
    <div>
      <h1 id="flow-h">{flow.title}</h1>
      <p class="lede">{flow.lede}</p>
    </div>
    {#if saved}<span class="saved">{saved}</span>{/if}
  </div>

  <div class="flow-nav">
    <button class="btn big" onclick={back} disabled={idx <= 0}>&larr; Back</button>
    <ol class="stepper">
      {#each flow.steps as [key, label, sub], i (key)}
        <li aria-current={key === step ? 'step' : undefined} class:done={i < idx}>
          <span class="num">{i < idx ? '✓' : i + 1}</span><span
            ><b>{label}</b><small>{sub}</small></span
          >
        </li>
      {/each}
    </ol>
    <div class="right">
      {#if isLast && mode !== 'fix'}<button
          class="btn big"
          onclick={() => finish(true)}
          disabled={busy}>{mode === 'frames' ? 'Done, next film' : 'Save, rate next'} &rarr;</button
        >{/if}
      <button class="btn primary big" data-testid="flow-next" onclick={next} disabled={!canNext}
        >{isLast ? (mode === 'frames' ? 'Done' : 'Save draft') : 'Continue →'}</button
      >
    </div>
  </div>

  {#if step === 'find'}
    <div class="card">
      <form
        class="finder"
        onsubmit={(e) => {
          e.preventDefault();
          search(1);
        }}
      >
        <input bind:this={qInput} bind:value={q} placeholder="Film title" aria-label="Film title" />
        <input
          bind:value={qYear}
          placeholder="Year"
          aria-label="Year"
          inputmode="numeric"
          maxlength="4"
        />
        <button class="btn primary big" disabled={searching || !q.trim()}
          >{searching ? 'Searching…' : 'Search'}</button
        >
      </form>
      {#if searchError}<p class="error">{searchError}</p>{/if}
      {#if results}
        {#if results.results.length}
          <div class="posters" aria-label="Results">
            {#each results.results as r (r.id)}
              <button class="pcard" aria-pressed={picked?.id === r.id} onclick={() => choose(r)}>
                {#if r.rated}<span class="chip warn flag">Rated</span>{/if}
                <Poster path={r.poster} size="w342" />
                <b>{r.title}</b>
                <small
                  >{r.year ?? 'no date'}{r.originalTitle ? ` · ${r.originalTitle}` : ''} · {r.votes.toLocaleString()}
                  votes</small
                >
              </button>
            {/each}
          </div>
          {#if page < results.totalPages}
            <div class="more">
              <button class="btn" onclick={() => search(page + 1)} disabled={searching}
                >More results</button
              >
            </div>
          {/if}
        {:else}
          <p class="muted">No results. Try fewer words, or leave the year out.</p>
        {/if}
      {/if}
      {#if looking}<p class="muted">Looking up the film…</p>{/if}
      {#if info && !looking}
        <div class="pick">
          <Poster path={info.film.poster} size="w185" cls="pick-poster" />
          <div>
            <h2>{info.film.title} <span class="muted">({info.film.year ?? '?'})</span></h2>
            <p class="facts">
              {directors.join(', ') || 'Director unknown'}{info.film.runtime
                ? ` · ${info.film.runtime} min`
                : ''}{info.film.genres.length ? ` · ${info.film.genres.join(', ')}` : ''}
            </p>
            <p class="facts">{info.film.cast.join(', ')}</p>
            <div class="chips">
              {#if info.film.omdb.ratings?.imdb}<span class="chip"
                  >IMDb {info.film.omdb.ratings.imdb}</span
                >{/if}
              {#if info.film.omdb.ratings?.rottenTomatoes != null}<span class="chip"
                  >RT {info.film.omdb.ratings.rottenTomatoes}%</span
                >{/if}
              {#if info.film.omdb.ratings?.metacritic != null}<span class="chip"
                  >MC {info.film.omdb.ratings.metacritic}</span
                >{/if}
              {#if info.film.tmdbRating}<span class="chip">TMDB {info.film.tmdbRating.score}</span
                >{/if}
              <span class="chip {info.film.omdb.status === 'limit' ? 'warn' : ''}"
                >OMDb {info.film.omdb.status}</span
              >
            </div>
            <p class="slug mono">/movie/{info.film.slug}</p>
            {#if info.rated}
              <p class="rated">
                <span class="chip warn">Already rated</span> line {info.rated.line}, overall
                <b>{fmtScore(info.rated.overall)}</b>,
                {info.rated.frames ? `${info.rated.frames} frames published` : 'no frames yet'}.
                Adding it again is blocked.
              </p>
              <div class="opts">
                <button class="btn primary" onclick={() => startMode('rerate')}>Re-rate</button>
                <button class="btn" onclick={() => startMode('fix')}>Fix title or year</button>
                <button class="btn" onclick={() => startMode('frames')}>Add frames</button>
              </div>
            {/if}
          </div>
        </div>
      {/if}
      {#if queue}<p class="muted queue">
          {queue} draft{queue > 1 ? 's' : ''} saved in this run. Pick the next film.
        </p>{/if}
    </div>
  {:else if step === 'score' && info}
    <div class="score-grid">
      <ScoreInput bind:this={scoreInput} bind:scores {previous} onchange={autosave} />
      <PostPreview {scores} {year} bind:tag ontag={autosave} />
    </div>
    <Calibration
      {scores}
      {title}
      {year}
      {directors}
      sameDirector={info.sameDirector}
      {rated}
      {excludeIds}
    />
    <p class="hint muted">
      Click a number or type: <kbd>0</kbd>–<kbd>5</kbd> fills a part and moves on,
      <kbd>Backspace</kbd>
      goes back, a pasted line of ten digits fills everything.{#if previous}
        Dashed outline: the score before this re-rate.{/if}
    </p>
  {:else if step === 'frames' && info}
    <div class="frames-head">
      <p class="muted">
        <b>{info.film.title}</b> ({info.film.year ?? '?'}). Dropped frames stay on this computer
        until a release publishes them.
      </p>
      {#if mode !== 'frames'}<button class="btn" onclick={() => go('save')}>Skip for now</button
        >{/if}
    </div>
    <FrameSheet id={filmId} bind:summary={frameSummary} />
  {:else if step === 'fix' && info}
    <div class="card">
      <div class="fix">
        <label>Title (yours)<input bind:value={title} /></label>
        <label
          >Year<input
            type="number"
            min="1880"
            max="2100"
            value={year}
            oninput={(e) => (year = Number(e.currentTarget.value) || null)}
          /></label
        >
        <div class="idbox">
          <span class="lab">TMDB id</span>
          <div class="idrow">
            <input value={info.rated.ids.join(', ')} readonly />
            {#if !changeId}<button class="btn" onclick={() => (changeId = true)}>Change</button
              >{/if}
          </div>
        </div>
      </div>
      {#if changeId}
        {#if info.rated.frames > 0}
          <div class="guard block">
            <b>The TMDB id cannot change.</b> This film has {info.rated.frames} published frames in
            <span class="mono">stills/{info.rated.ids[0]}/</span>. Published frames are never
            renamed, so the film keeps this id. Title and year can still change.
            <button class="btn" onclick={() => (changeId = false)}>Keep the id</button>
          </div>
        {:else if info.rated.ids.length > 1}
          <div class="guard block">
            This row covers several TMDB films ({info.rated.ids.join(', ')}); change it by hand if
            needed.
          </div>
        {:else}
          <div class="guard warn">
            <div class="idrow">
              <input bind:value={newId} placeholder="New TMDB id" inputmode="numeric" />
              <button class="btn" onclick={checkId}>Check</button>
              <button
                class="btn"
                onclick={() => ((changeId = false), (newInfo = null), (idError = ''))}
                >Cancel</button
              >
            </div>
            {#if idError}<p class="error">{idError}</p>{/if}
            {#if newInfo && !idError}
              <p><b>{newInfo.film.title} ({newInfo.film.year})</b>. The page address changes:</p>
              <p class="mono">/movie/{oldSlug} → /movie/{newInfo.film.slug}</p>
              <p>The old address will stop working. No frames exist yet, so nothing else moves.</p>
            {/if}
          </div>
        {/if}
      {/if}
      <p class="muted note">
        Title and year are your display values; the site keys on the TMDB id.
      </p>
    </div>
  {:else if step === 'save' && info}
    <div class="card summary">
      <Poster path={info.film.poster} size="w185" cls="sum-poster" />
      <div>
        <div class="kind">
          {mode === 'new'
            ? 'New film draft'
            : mode === 'rerate'
              ? 'Re-rate draft'
              : mode === 'frames'
                ? 'Frames'
                : 'Edit draft'}
        </div>
        {#if mode === 'new'}
          <div class="names">
            <label>Title in your ratings<input bind:value={title} oninput={autosave} /></label>
            <label
              >Year<input
                type="number"
                min="1880"
                max="2100"
                value={year}
                oninput={(e) => ((year = Number(e.currentTarget.value) || null), autosave())}
              /></label
            >
          </div>
        {:else}
          <h2>{title} <span class="muted">({year})</span></h2>
        {/if}
        {#if mode === 'fix'}
          <p class="mono">
            {info.rated.title} ({info.rated.year}) → {title} ({year}){changeId && newInfo
              ? ` · TMDB ${info.rated.ids[0]} → ${newId}`
              : ''}
          </p>
        {:else if mode === 'frames'}
          <p data-testid="frames-summary">
            {frameSummary?.count
              ? `${frameSummary.count} new frame${frameSummary.count > 1 ? 's' : ''}`
              : 'No new frames'}{frameSummary?.hasPublished
              ? ', numbered after the published ones (the lead stays)'
              : ''}.{frameSummary?.notEncoded
              ? ' Some are not encoded yet; the release encodes them.'
              : ''}
          </p>
        {:else}
          <p class="mono">
            <span class="c">{scores.slice(0, 5).join(' ')}</span> |
            <span class="f">{scores.slice(5).join(' ')}</span>
            · overall
            <b>{t.overall}</b>{#if previous}
              (was {fmtScore(info.rated?.overall)}){/if}
          </p>
        {/if}
        <p class="muted">
          {mode === 'new'
            ? 'The draft lands at the end of the ratings file when you apply it.'
            : mode === 'frames'
              ? 'The ratings file is not touched.'
              : 'The row keeps its place in the ratings file.'}
          {#if mode !== 'frames' && frameSummary?.count}
            {frameSummary.count} new frame{frameSummary.count > 1 ? 's' : ''} go out with the release.
          {/if}
        </p>
      </div>
    </div>
    {#if mode !== 'fix'}
      <div class="kit" class:solo={mode === 'frames'}>
        {#if mode !== 'frames'}
          <div class="card post">
            <div class="post-head">
              <h2>Post</h2>
              <button class="btn" onclick={() => copyText(postKit({ tag, year, scores }))}
                >Copy text</button
              >
            </div>
            {#if frameSummary?.lead}<img
                class="one"
                src={frameSummary.lead.src}
                alt="Lead frame"
              />{/if}
            <pre class="mono">{postKit({ tag, year, scores })}</pre>
          </div>
        {/if}
        <div class="card post">
          <h2>Replies (P.S.)</h2>
          {#if frameSummary?.groups.length}
            <div class="replies" data-testid="replies">
              {#each frameSummary.groups as g, i (i)}
                {@const text = g.title ? `P.S. ${g.title}` : 'P.S.'}
                <div class="reply">
                  <div class="post-head">
                    <pre class="mono">{text}</pre>
                    <button class="btn small" onclick={() => copyText(text)}>Copy text</button>
                  </div>
                  <div class="q4">
                    {#each g.images as src (src)}<img {src} alt="" loading="lazy" />{/each}
                  </div>
                </div>
              {/each}
            </div>
          {:else}
            <p class="muted">No replies: no frame groups yet.</p>
          {/if}
        </div>
      </div>
    {/if}
  {/if}
</section>

<style>
  .head {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 1rem;
  }
  .saved {
    font-size: 0.8rem;
    color: var(--ink-muted);
    display: inline-flex;
    gap: 0.35rem;
    align-items: center;
    margin-bottom: 1.4rem;
  }
  .saved::before {
    content: '';
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ok);
  }
  .flow-nav {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 0.8rem;
    align-items: center;
    margin: 0 0 1.6rem;
  }
  .right {
    display: flex;
    gap: 0.6rem;
  }
  .stepper {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: 1fr;
    gap: 0.6rem;
  }
  .stepper li {
    display: flex;
    align-items: center;
    gap: 0.7rem;
    padding: 0.75rem 0.9rem;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--bg-panel);
    color: var(--ink-muted);
  }
  .stepper li[aria-current='step'] {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .num {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-weight: 600;
    border: 2px solid var(--border-strong);
    flex: none;
  }
  li[aria-current='step'] .num {
    border-color: var(--accent);
    color: var(--accent);
  }
  li.done .num {
    background: var(--ok);
    border-color: var(--ok);
    color: var(--bg);
  }
  .stepper b {
    display: block;
    color: var(--ink);
    font-weight: 600;
  }
  .stepper small {
    font-size: 0.78rem;
  }
  .finder {
    display: grid;
    grid-template-columns: 1fr 120px auto;
    gap: 0.7rem;
  }
  .finder input,
  .fix input,
  .names input,
  .idrow input {
    padding: 0.75rem 0.9rem;
    font-size: 1.02rem;
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    background: var(--bg-raised);
    min-width: 0;
  }
  .error {
    color: var(--bad);
  }
  .posters {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 1rem;
    margin-top: 1.3rem;
  }
  .pcard {
    position: relative;
    border: 2px solid transparent;
    border-radius: 12px;
    padding: 0.5rem;
    background: var(--bg-raised);
    cursor: pointer;
    text-align: left;
    display: grid;
    gap: 0.45rem;
    align-content: start;
  }
  .pcard[aria-pressed='true'] {
    border-color: var(--accent);
  }
  .pcard b {
    font: 600 1.02rem/1.2 var(--font-display);
  }
  .pcard small {
    color: var(--ink-muted);
  }
  .flag {
    position: absolute;
    top: 0.9rem;
    left: 0.9rem;
    background: var(--bg);
    z-index: 1;
  }
  .more {
    margin-top: 1rem;
    text-align: center;
  }
  .pick {
    margin-top: 1.3rem;
    padding-top: 1.1rem;
    border-top: 1px solid var(--border);
    display: grid;
    grid-template-columns: 120px 1fr;
    gap: 1.2rem;
  }
  .pick h2 {
    font-size: 1.6rem;
  }
  .facts {
    color: var(--ink-muted);
    margin: 0.3rem 0 0;
    font-size: 0.92rem;
  }
  .chips {
    display: flex;
    gap: 0.4rem;
    flex-wrap: wrap;
    margin-top: 0.6rem;
  }
  .slug {
    color: var(--ink-faint);
    font-size: 0.82rem;
    margin: 0.5rem 0 0;
  }
  .rated {
    margin: 0.8rem 0 0;
  }
  .opts {
    display: flex;
    gap: 0.6rem;
    margin-top: 0.7rem;
  }
  .queue {
    margin: 1rem 0 0;
  }
  .score-grid {
    display: grid;
    grid-template-columns: 1fr 340px;
    gap: 1.2rem;
    align-items: start;
    margin-bottom: 1.2rem;
  }
  .hint {
    font-size: 0.82rem;
  }
  .fix {
    display: grid;
    grid-template-columns: 1fr 140px 1fr;
    gap: 1rem;
    align-items: end;
  }
  .fix label,
  .names label {
    display: grid;
    gap: 0.35rem;
    font-size: 0.85rem;
    color: var(--ink-muted);
  }
  .idbox {
    display: grid;
    gap: 0.35rem;
  }
  .lab {
    font-size: 0.85rem;
    color: var(--ink-muted);
  }
  .idrow {
    display: flex;
    gap: 0.5rem;
  }
  .idrow input {
    flex: 1;
  }
  .guard {
    margin-top: 1rem;
    padding: 0.8rem 1rem;
    border-radius: 12px;
    display: grid;
    gap: 0.5rem;
  }
  .guard p {
    margin: 0;
  }
  .guard.block {
    border: 1px solid color-mix(in srgb, var(--bad) 55%, transparent);
    background: color-mix(in srgb, var(--bad) 8%, transparent);
  }
  .guard.warn {
    border: 1px solid color-mix(in srgb, var(--warn) 55%, transparent);
    background: color-mix(in srgb, var(--warn) 8%, transparent);
  }
  .note {
    font-size: 0.88rem;
    margin: 0.9rem 0 0;
  }
  .summary {
    display: grid;
    grid-template-columns: 110px 1fr;
    gap: 1.3rem;
    align-items: center;
  }
  .kind {
    font-size: 0.78rem;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: var(--ink-faint);
  }
  .summary h2 {
    font-size: 1.7rem;
  }
  .names {
    display: grid;
    grid-template-columns: 1fr 120px;
    gap: 0.8rem;
    margin: 0.4rem 0;
  }
  .c {
    color: var(--content-c);
  }
  .f {
    color: var(--form-c);
  }
  .kit {
    display: grid;
    grid-template-columns: 1.1fr 1fr;
    gap: 1.2rem;
    align-items: start;
    margin-top: 1.2rem;
  }
  .kit.solo {
    grid-template-columns: minmax(0, 640px);
  }
  .post h2 {
    font-size: 1.25rem;
  }
  .one {
    width: 100%;
    aspect-ratio: 2.4 / 1;
    object-fit: cover;
    border-radius: 10px;
    margin-top: 0.6rem;
  }
  .replies {
    display: grid;
    gap: 0.8rem;
    margin-top: 0.6rem;
    border-left: 2px solid var(--border-strong);
    padding-left: 1rem;
  }
  .reply {
    display: grid;
    gap: 0.4rem;
  }
  .reply pre {
    margin: 0;
  }
  .q4 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 3px;
    border-radius: 10px;
    overflow: hidden;
  }
  .q4 img {
    width: 100%;
    aspect-ratio: 16 / 9;
    object-fit: cover;
    display: block;
  }
  .frames-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    margin-bottom: 0.8rem;
  }
  .frames-head p {
    margin: 0;
  }
  .post-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .post pre {
    margin: 0.6rem 0 0;
    white-space: pre-wrap;
  }
  @media (max-width: 1100px) {
    .flow-nav {
      grid-template-columns: 1fr 1fr;
    }
    .stepper {
      grid-column: 1 / -1;
      grid-row: 1;
    }
    .right {
      justify-content: flex-end;
    }
    .score-grid,
    .kit {
      grid-template-columns: 1fr;
    }
  }
  @media (max-width: 760px) {
    .stepper {
      grid-auto-flow: row;
    }
    .finder,
    .fix,
    .pick {
      grid-template-columns: 1fr;
    }
    .summary {
      grid-template-columns: 72px 1fr;
      gap: 0.8rem;
    }
    .frames-head {
      flex-direction: column;
      align-items: flex-start;
    }
  }
</style>
