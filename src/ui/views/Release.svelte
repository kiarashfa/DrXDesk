<script>
  // Release: frames go out first, then the site. Automatic steps follow each other;
  // commits and pushes wait for their button. Everything is kept on the server, so a
  // closed page or a restart picks up where it stopped.
  import EmptyState from '../components/EmptyState.svelte';
  import {
    abandonRelease,
    acceptChurn,
    cancelJob,
    getRelease,
    overrideLive,
    runAction,
    setReleaseMessages,
    setReleaseOptions,
    startRelease,
  } from '../lib/api.js';
  import { say } from '../lib/toast.svelte.js';

  const KIND = {
    add: 'New film',
    rerate: 'Re-rate',
    edit: 'Fix',
    change: 'Change',
    remove: 'Removed',
  };
  const BUTTON = {
    mc: 'Commit DrXMedia',
    mp: 'Push DrXMedia',
    rc: 'Commit DrXRates',
    rp: 'Push DrXRates',
  };
  const HINT = {
    pre: 'On main, clean except this release, not behind origin/main',
    pub: 'Encode what is missing, then copy the frames into DrXMedia',
    mc: 'stills/<films>/, stills.json, stills-ledger.jsonl, index.html',
    mp: 'origin main',
    live: 'The first new frame of each film answers online',
    data: 'Site data, OMDb for films still missing it, ids resolve',
    churn: 'Only expected files changed',
    build: 'Optional: the whole site builds',
    rc: 'data/ratings.json and data/generated/*',
    rp: 'origin main; waits until the frames are online',
    deploy: 'The GitHub Actions run of the pushed commit',
  };

  let view = $state(null);
  let error = $state('');
  let pick = $state(new Set());
  let fullBuild = $state(false);
  let starting = $state(false);
  let running = $state(null); // { id, label, done, total }
  let log = $state([]);
  let typed = $state('');
  let confirmAbandon = $state(false);
  let messages = $state(null);

  let R = $derived(view?.release ?? null);
  let next = $derived(view?.next ?? null);
  let busy = $derived(!!running || !!view?.running);

  async function load() {
    try {
      view = await getRelease();
      error = '';
      if (view.candidates && !pick.size && !starting)
        pick = new Set(view.candidates.frames.filter((f) => f.rated).map((f) => f.id));
      if (view.release) messages = $state.snapshot(view.release.messages);
    } catch (e) {
      error = e.message;
    }
  }
  load();

  // A step running from another page or before a reload: follow it until it ends.
  $effect(() => {
    if (!view?.running || running) return;
    const t = setTimeout(load, 2000);
    return () => clearTimeout(t);
  });

  async function start() {
    starting = true;
    try {
      await startRelease([...pick], fullBuild);
      await load();
      await go();
    } catch (e) {
      say(e.message);
    } finally {
      starting = false;
    }
  }

  async function go(step) {
    running = { label: 'Starting', done: 0, total: 0 };
    log = [];
    try {
      const job = await runAction(
        'release-run',
        step ? { step } : {},
        (l) => (log = [...log.slice(-300), l.line]),
        (s) => {
          running = {
            id: s.id,
            label: s.progress?.label ?? 'Working',
            done: s.progress?.done ?? 0,
            total: s.progress?.total ?? 0,
          };
        },
      );
      const r = job.result;
      if (job.state === 'failed') say(job.error ?? 'The step failed');
      else if (job.state === 'cancelled') say('Stopped. Run the step again to go on.');
      else if (r && !r.ok) say(r.error);
      else if (r?.status === 'done') say('Release finished');
    } catch (e) {
      say(e.message);
    } finally {
      running = null;
      await load();
    }
  }

  async function cancel() {
    const id = running?.id ?? view?.running?.id;
    if (id) await cancelJob(id).catch((e) => say(e.message));
  }

  async function act(fn, ok) {
    try {
      view = await fn();
      if (view.release) messages = $state.snapshot(view.release.messages);
      if (ok) say(ok);
    } catch (e) {
      say(e.message);
    }
  }
  const saveMessages = () => act(() => setReleaseMessages(messages));
  const setDetails = (on) => {
    messages.media.on = on;
    messages.rates.on = on;
    saveMessages();
  };

  const stateWord = (st) =>
    ({
      done: 'done',
      skip: 'not needed',
      rehearsed: 'rehearsed',
      failed: 'failed',
      warn: 'look at this',
      run: 'running',
      ready: 'next',
      wait: '',
    })[st] ?? st;
  const date = (ms) =>
    new Date(ms).toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
</script>

<section aria-labelledby="release-h">
  <h1 id="release-h">Release</h1>
  <p class="lede">Frames go out first, then the site, once the new frames are online.</p>
  {#if error}<p class="error">{error}</p>{/if}
  {#if view && !view.gitWrite}
    <p class="rehearsal" data-testid="rehearsal">
      <b>Rehearsal.</b> Git writes are off, so commit and push steps show the exact commands they would
      run instead. Start DrXDesk from its launcher to release for real.
    </p>
  {/if}

  {#if view && !R}
    {@const c = view.candidates}
    {#if !c.ratings.length && !c.frames.length && !c.unapplied?.length}
      <EmptyState
        title="Nothing to release"
        text="Applied drafts and dropped frames show up here, ready to go out in order."
      />
    {:else}
      <div class="card out" data-testid="candidates">
        <h2>Going out</h2>
        {#if c.unapplied?.length}
          <div class="notice" data-testid="unapplied">
            <b
              >{c.unapplied.length} draft{c.unapplied.length > 1 ? 's are' : ' is'} not applied yet, so
              {c.unapplied.length > 1 ? 'they do' : 'it does'} not go out:</b
            >
            {c.unapplied.map((d) => `${d.title} (${d.year}, ${d.status})`).join('; ')}.
            <a href="#/drafts">Apply in Drafts</a>, then come back.
          </div>
        {/if}
        {#if c.ratings.length}
          <h3>Ratings file</h3>
          <ul class="films">
            {#each c.ratings as ch (ch.line + ch.kind)}
              <li>
                <span class="chip">{KIND[ch.kind]}</span>
                <b>{ch.title}</b> <span class="muted">({ch.year})</span>
                <small class="faint">line {ch.line}</small>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="muted">No changes to the ratings file.</p>
        {/if}
        {#if c.frames.length}
          <h3>Frames</h3>
          <ul class="films">
            {#each c.frames as f (f.id)}
              <li>
                <label>
                  <input
                    type="checkbox"
                    checked={pick.has(f.id)}
                    disabled={!f.rated}
                    onchange={(e) => {
                      const s = new Set(pick);
                      if (e.currentTarget.checked) s.add(f.id);
                      else s.delete(f.id);
                      pick = s;
                    }}
                  />
                  <b>{f.title ?? `TMDB ${f.id}`}</b>
                  {#if f.year}<span class="muted">({f.year})</span>{/if}
                </label>
                <span class="chip">{f.files} frame{f.files > 1 ? 's' : ''}</span>
                {#if !f.rated}<span class="chip warn"
                    >not rated yet: the site shows frames of rated films only</span
                  >{/if}
                <span class="chip {f.encode.full === f.encode.total ? 'ok' : ''}"
                  >{f.encode.full === f.encode.total
                    ? 'encoded'
                    : 'encodes during the release'}</span
                >
                <a class="faint" href="#/new?frames={f.id}">open</a>
              </li>
            {/each}
          </ul>
        {/if}
        <label class="opt"
          ><input type="checkbox" bind:checked={fullBuild} /> Also run the full site build (slower)</label
        >
        <button
          class="btn primary big"
          onclick={start}
          disabled={starting || busy || (!c.ratings.length && !pick.size)}>Start release</button
        >
      </div>
    {/if}
  {/if}

  {#if R}
    <div class="rel-grid">
      <div class="card">
        <ol class="timeline" data-testid="timeline">
          {#each view.steps as s (s.id)}
            {@const st = R.steps[s.id]}
            {@const isNext = next === s.id}
            {@const isRunning = busy && (st.state === 'run' || (isNext && running))}
            <li class={isRunning ? 'run' : st.state} class:next={isNext} data-step={s.id}>
              <b>{s.label}</b>
              <span class="state">{isRunning ? 'running' : stateWord(st.state)}</span>
              <small>{st.detail ?? HINT[s.id]}</small>
              {#if st.note}<small class="warn">{st.note}</small>{/if}
              {#if st.error}<small class="bad">{st.error}</small>{/if}
              {#each st.problems ?? [] as p (p)}<small class="bad">· {p}</small>{/each}
              {#each st.warnings ?? [] as w (w)}<small class="warn">· {w}</small>{/each}
              {#if isRunning}
                <div class="act">
                  <span class="muted">{running?.label ?? 'Working'}</span>
                  {#if running?.total}<progress max={running.total} value={running.done}
                    ></progress>{/if}
                  <button class="btn small" onclick={cancel}>Cancel</button>
                </div>
              {:else if isNext && !busy}
                <div class="act">
                  {#if st.state === 'warn'}
                    <button class="btn primary" onclick={() => act(acceptChurn).then(() => go())}
                      >Accept and continue</button
                    >
                  {:else if BUTTON[s.id]}
                    <button class="btn primary" data-testid="step-button" onclick={() => go(s.id)}
                      >{BUTTON[s.id]}{view.gitWrite ? '' : ' (rehearsal)'}</button
                    >
                  {:else}
                    <button class="btn primary" onclick={() => go()}
                      >{st.state === 'failed' ? 'Run again' : 'Run'}</button
                    >
                  {/if}
                  {#if s.id === 'live' && st.state === 'failed'}
                    <span class="override">
                      <input
                        bind:value={typed}
                        placeholder={`Type: ${view.overridePhrase}`}
                        aria-label="Typed confirmation to go on without the live check"
                      />
                      <button
                        class="btn"
                        disabled={typed.trim().toLowerCase() !== view.overridePhrase}
                        onclick={() => act(() => overrideLive(typed), 'Live check overridden')}
                        >Go on without it</button
                      >
                    </span>
                  {/if}
                </div>
              {/if}
              {#if s.id === 'deploy' && R.repos.rates.run?.url}
                <a href={R.repos.rates.run.url} target="_blank" rel="noreferrer">Open the run</a>
              {/if}
            </li>
          {/each}
        </ol>
        {#if log.length}
          <details class="log">
            <summary>Log ({log.length} lines)</summary>
            <pre class="mono">{log.join('\n')}</pre>
          </details>
        {/if}
      </div>

      <div class="card">
        <h2>Going out</h2>
        <div class="films-out">
          {#each R.ratings.changes as ch (ch.line + ch.kind)}
            {@const film = R.films[ch.ids[0]]}
            <div class="f">
              <b>{ch.title}</b> <span class="muted">({ch.year})</span>
              <div class="tags">
                <span class="chip">{KIND[ch.kind]}</span>
                {#if film}<span class="chip {film.omdb === 'yes' ? 'ok' : 'warn'}"
                    >OMDb {film.omdb === 'yes' ? 'ready' : film.omdb}</span
                  >{/if}
                {#if R.frames.find((f) => f.id === ch.ids[0])}<span class="chip"
                    >{R.frames.find((f) => f.id === ch.ids[0]).count} frames</span
                  >{/if}
              </div>
              {#if film?.slug}<div class="faint mono slug">/movie/{film.slug}</div>{/if}
            </div>
          {/each}
          {#each R.frames.filter((f) => !R.ratings.changes.some((c) => c.ids[0] === f.id)) as f (f.id)}
            <div class="f">
              <b>{f.title ?? `TMDB ${f.id}`}</b>
              {#if f.year}<span class="muted">({f.year})</span>{/if}
              <div class="tags">
                <span class="chip">Frames</span><span class="chip">{f.count} frames</span>
                {#if f.firstNew}<span class="chip">from {String(f.firstNew).padStart(3, '0')}</span
                  >{/if}
              </div>
            </div>
          {/each}
        </div>
        {#if R.repos.media.publish}
          <p class="muted small">
            DrXMedia: {R.repos.media.publish.copies} files, {(
              R.repos.media.publish.bytes / 1e6
            ).toFixed(1)} MB, ledger +{R.repos.media.publish.ledgerAdded}{R.repos.media.meter
              ? `; frame host at ${Math.round(R.repos.media.meter.share * 100)}% of 1 GB`
              : ''}
          </p>
        {/if}
        {#if messages}
          <label class="opt"
            ><input
              type="checkbox"
              checked={messages.media.on && messages.rates.on}
              onchange={(e) => setDetails(e.currentTarget.checked)}
            /> Add details under the commit titles</label
          >
          {#each [['media', 'DrXMedia commit', R.frames.length > 0], ['rates', 'DrXRates commit', true]] as [key, label, shown] (key)}
            {#if shown}
              <div class="commit">
                <h3>{label}</h3>
                <input
                  type="text"
                  bind:value={messages[key].title}
                  maxlength="72"
                  aria-label="{label} title"
                  onchange={saveMessages}
                />
                {#if messages[key].on}
                  <textarea
                    bind:value={messages[key].details}
                    aria-label="{label} details"
                    onchange={saveMessages}></textarea>
                {/if}
              </div>
            {/if}
          {/each}
        {/if}
        {#if ['wait', 'skip', 'ready'].includes(R.steps.build.state)}
          <label class="opt"
            ><input
              type="checkbox"
              checked={R.options.fullBuild}
              disabled={busy}
              onchange={(e) => act(() => setReleaseOptions({ fullBuild: e.currentTarget.checked }))}
            /> Also run the full site build</label
          >
        {/if}
        <div class="abandon">
          {#if confirmAbandon}
            <span class="muted small"
              >{R.steps.pub.state === 'done' && R.steps.mc.state !== 'done'
                ? 'The published frames stay in DrXMedia uncommitted; the next release refuses until they are committed or removed.'
                : 'The release closes; nothing is undone.'}</span
            >
            <button
              class="btn danger"
              disabled={busy}
              onclick={() =>
                act(abandonRelease, 'Release abandoned').then(() => (confirmAbandon = false))}
              >Abandon it</button
            >
            <button class="btn" onclick={() => (confirmAbandon = false)}>Keep it</button>
          {:else}
            <button class="btn" disabled={busy} onclick={() => (confirmAbandon = true)}
              >Abandon release</button
            >
          {/if}
        </div>
      </div>
    </div>
  {/if}

  {#if view?.history.length}
    <h2 class="sub">Earlier releases</h2>
    <ul class="history">
      {#each view.history as h (h.id)}
        <li>
          <span class="chip {h.status === 'done' ? 'ok' : ''}">{h.status}</span>
          {date(h.closedAt ?? h.createdAt)} · {h.ratings} ratings change{h.ratings === 1
            ? ''
            : 's'},
          {h.frames} film{h.frames === 1 ? '' : 's'} with frames
          {#if h.run?.url}· <a href={h.run.url} target="_blank" rel="noreferrer">deploy</a>{/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .error,
  .bad {
    color: var(--bad);
  }
  .warn {
    color: var(--warn);
  }
  .notice {
    padding: 0.7rem 0.9rem;
    border-radius: 10px;
    border: 1px solid color-mix(in srgb, var(--warn) 55%, transparent);
    background: color-mix(in srgb, var(--warn) 8%, transparent);
    font-size: 0.92rem;
  }
  .rehearsal {
    padding: 0.7rem 1rem;
    border-radius: 12px;
    border: 1px solid color-mix(in srgb, var(--warn) 55%, transparent);
    background: color-mix(in srgb, var(--warn) 8%, transparent);
    margin: 0 0 1.2rem;
  }
  h2 {
    font-size: 1.25rem;
    margin-bottom: 0.8rem;
  }
  h3 {
    font-size: 1rem;
    margin: 0.8rem 0 0.4rem;
  }
  .out {
    display: grid;
    gap: 0.4rem;
    max-width: 760px;
  }
  .out .btn {
    justify-self: start;
    margin-top: 0.6rem;
  }
  .films {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.45rem;
  }
  .films li {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .films label {
    display: inline-flex;
    gap: 0.45rem;
    align-items: center;
  }
  .opt {
    display: flex;
    gap: 0.45rem;
    align-items: center;
    font-size: 0.9rem;
    color: var(--ink-muted);
    margin-top: 0.8rem;
  }
  .rel-grid {
    display: grid;
    grid-template-columns: 1fr 420px;
    gap: 1.2rem;
    align-items: start;
  }
  .timeline {
    list-style: none;
    margin: 0;
    padding: 0 0 0 1.2rem;
    border-left: 2px solid var(--border);
    display: grid;
    gap: 0.9rem;
  }
  .timeline li {
    position: relative;
    padding-left: 1rem;
    display: grid;
    gap: 0.15rem;
  }
  .timeline li::before {
    content: '';
    position: absolute;
    left: -1.95rem;
    top: 0.25rem;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--bg);
    border: 2px solid var(--border-strong);
  }
  .timeline li.done::before,
  .timeline li.rehearsed::before {
    background: var(--ok);
    border-color: var(--ok);
  }
  .timeline li.rehearsed::before {
    background: color-mix(in srgb, var(--ok) 35%, var(--bg));
  }
  .timeline li.next::before {
    border-color: var(--accent);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .timeline li.failed::before {
    border-color: var(--bad);
    background: var(--bad);
  }
  .timeline li.warn::before {
    border-color: var(--warn);
    background: var(--warn);
  }
  .timeline li.run::before {
    border-color: var(--accent);
    border-top-color: transparent;
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .timeline li.skip,
  .timeline li.skip small,
  .timeline li.wait small {
    color: var(--ink-faint);
  }
  .state {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    color: var(--ink-faint);
  }
  .timeline small {
    color: var(--ink-muted);
    overflow-wrap: anywhere;
  }
  .act {
    margin-top: 0.45rem;
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .act progress {
    flex: 1;
    min-width: 120px;
    accent-color: var(--accent);
  }
  .override {
    display: inline-flex;
    gap: 0.4rem;
  }
  .override input,
  .commit input {
    padding: 0.45rem 0.6rem;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    background: var(--bg-raised);
  }
  .log {
    margin-top: 1rem;
  }
  .log pre {
    max-height: 260px;
    overflow: auto;
    font-size: 0.75rem;
    white-space: pre-wrap;
  }
  .films-out {
    display: grid;
    gap: 0.8rem;
  }
  .films-out .f {
    border-bottom: 1px solid var(--border);
    padding-bottom: 0.7rem;
  }
  .films-out b {
    font-family: var(--font-display);
    font-size: 1.05rem;
  }
  .tags {
    display: flex;
    gap: 0.35rem;
    flex-wrap: wrap;
    margin-top: 0.3rem;
  }
  .slug {
    font-size: 0.74rem;
    margin-top: 0.2rem;
  }
  .small {
    font-size: 0.85rem;
  }
  .commit {
    display: grid;
    gap: 0.45rem;
    padding: 0.8rem 0;
    border-top: 1px solid var(--border);
    margin-top: 0.6rem;
  }
  .commit h3 {
    margin: 0;
  }
  .commit input {
    font: 600 0.92rem var(--font-mono);
  }
  .commit textarea {
    width: 100%;
    min-height: 70px;
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    background: var(--bg-raised);
    padding: 0.5rem 0.6rem;
    font: 0.82rem var(--font-mono);
    box-sizing: border-box;
  }
  .abandon {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 1rem;
  }
  .btn.danger {
    color: var(--bad);
    border-color: color-mix(in srgb, var(--bad) 55%, transparent);
  }
  .sub {
    margin-top: 2rem;
  }
  .history {
    list-style: none;
    padding: 0;
    display: grid;
    gap: 0.4rem;
    color: var(--ink-muted);
  }
  @media (max-width: 1100px) {
    .rel-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
