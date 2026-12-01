<script>
  // Health: repositories, keys (with an on-demand check), OMDb coverage and its cache,
  // the frame host's size, free disk space, the last apply with Undo, the release.
  import { checkService, runAction } from '../lib/api.js';
  import { say } from '../lib/toast.svelte.js';

  /** @type {{ health: object | null, error: string, onrefresh?: () => void }} */
  let { health, error, onrefresh = () => {} } = $props();

  let checking = $state('');
  let confirmUndo = $state(false);
  let undoing = $state(false);

  const repoLine = (r) =>
    r.ok
      ? `${r.branch ?? 'no branch'} · ${r.changes ? `${r.changes} changed file${r.changes > 1 ? 's' : ''}` : 'clean'}` +
        (r.upstream ? ` · ${r.ahead} ahead, ${r.behind} behind ${r.upstream}` : ' · no upstream')
      : r.error;
  const gb = (b) => `${(b / 1024 ** 3).toFixed(1)} GB`;
  const mb = (b) => `${(b / 1e6).toFixed(0)} MB`;
  const pct = (x) => `${Math.round(x * 100)}%`;
  const date = (ms) =>
    new Date(ms).toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });

  async function check(service) {
    checking = service;
    try {
      const r = await checkService(service);
      say(r.message);
      onrefresh();
    } catch (e) {
      say(e.message);
    } finally {
      checking = '';
    }
  }

  async function undo() {
    undoing = true;
    try {
      const job = await runAction('undo-apply');
      const r = job.result;
      say(
        r?.ok
          ? 'The ratings file is back as it was before the last apply'
          : (r?.message ?? job.error),
      );
    } catch (e) {
      say(e.message);
    } finally {
      undoing = false;
      confirmUndo = false;
      onrefresh();
    }
  }
</script>

<section class="panel" id="health-panel" aria-label="Health">
  <h2>Health</h2>
  {#if error}
    <p class="muted">{error}</p>
  {:else if !health}
    <p class="muted">Checking…</p>
  {:else}
    <ul>
      {#each health.repos as r (r.name)}
        <li class:warn={!r.ok || r.changes > 0 || r.behind > 0}>
          <span><b>{r.name}</b><small>{repoLine(r)}</small></span>
        </li>
      {/each}
      {#each health.problems as p (p)}
        <li class="warn"><span><b>Setup</b><small>{p}</small></span></li>
      {/each}
      {#each [['tmdb', 'TMDB key', ''], ['omdb', 'OMDb key', ' (uses 1 request)']] as [k, label, cost] (k)}
        {@const c = health.checks?.[k]}
        <li class:warn={!health.keys[k] || c?.ok === false}>
          <span>
            <b>{label}</b>
            <small
              >{health.keys[k] ? 'present' : 'missing from DrXRates/.env'}{c
                ? ` · ${c.message} (${date(c.at)})`
                : ''}</small
            >
            {#if health.keys[k]}
              <button class="link" disabled={!!checking} onclick={() => check(k)}
                >{checking === k ? 'Checking…' : `Check${cost}`}</button
              >
            {/if}
          </span>
        </li>
      {/each}
      {#if health.omdb?.coverage}
        {@const cv = health.omdb.coverage}
        <li class:warn={cv.limitHit}>
          <span
            ><b>OMDb coverage</b><small
              >{cv.have?.toLocaleString()} of {cv.withImdbId?.toLocaleString()} films; rated {cv.ratedWithOmdb?.toLocaleString()}
              of {cv.rated?.toLocaleString()}{cv.limitHit
                ? ' · daily limit reached at the last build'
                : ''}</small
            ></span
          >
        </li>
      {/if}
      <li class="warn">
        <span>
          <b>OMDb cache</b>
          <small
            >{health.omdb?.cache?.present
              ? `${health.omdb.cache.files.toLocaleString()} answers, ${mb(health.omdb.cache.bytes)}. `
              : 'Missing! '}DrXRates/data/cache/omdb exists only on this computer. Back it up:
            rebuilding it costs about 21 days of the free quota.</small
          >
        </span>
      </li>
      {#if health.meter}
        <li class:warn={health.meter.warn || health.meter.packWarn}>
          <span
            ><b>Frame host size</b><small
              >{mb(health.meter.stills)} published{health.meter.waiting
                ? ` + ${mb(health.meter.waiting)} waiting`
                : ''} = {pct(health.meter.share)} of 1 GB{health.meter.pack != null
                ? ` · repository ${mb(health.meter.pack)} (${pct(health.meter.packShare)})`
                : ''}</small
            ></span
          >
        </li>
      {/if}
      {#each health.disk ?? [] as d (d.name)}
        <li class:warn={d.low}>
          <span
            ><b>Disk ({d.name})</b><small
              >{d.free == null ? 'unknown' : `${gb(d.free)} free of ${gb(d.total)}`}</small
            ></span
          >
        </li>
      {/each}
      <li>
        <span>
          <b>Last apply</b>
          <small
            >{health.backups?.last
              ? `${date(health.backups.last.at)} · ${health.backups.last.drafts.length} draft(s)${health.backups.last.undone ? ', undone' : ''} · ${health.backups.count} backup(s) kept`
              : 'None yet'}</small
          >
          {#if health.backups?.last && !health.backups.last.undone}
            {#if confirmUndo}
              <span class="confirm">
                <button class="link danger" disabled={undoing} onclick={undo}
                  >{undoing ? 'Undoing…' : 'Yes, undo it'}</button
                >
                <button class="link" onclick={() => (confirmUndo = false)}>Keep it</button>
              </span>
            {:else}
              <button class="link" onclick={() => (confirmUndo = true)}>Undo the last apply</button>
            {/if}
          {/if}
        </span>
      </li>
      <li>
        <span>
          <b>Release</b>
          <small
            >{health.release
              ? 'One release is open'
              : health.lastRelease
                ? `Last: ${health.lastRelease.status}, ${date(health.lastRelease.closedAt)}`
                : 'None from this desk yet'}</small
          >
          {#if health.release}<a class="link" href="#/release">Open it</a>{/if}
        </span>
      </li>
      <li>
        <span>
          <b>Git writes</b>
          <small
            >{health.gitWrite
              ? 'on: Commit and Push buttons work'
              : 'off: rehearsal mode, commits and pushes are shown, not run'}</small
          >
        </span>
      </li>
      <li>
        <span><b>Job</b><small>{health.job ? `${health.job.action} running` : 'idle'}</small></span>
      </li>
    </ul>
    <p class="ver faint">DrXDesk {health.version}</p>
  {/if}
</section>

<style>
  .panel {
    position: absolute;
    top: calc(100% + 10px);
    right: 0;
    width: min(400px, calc(100vw - 2rem));
    max-height: min(78vh, 760px);
    overflow: auto;
    background: var(--bg-panel);
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    box-shadow: 0 18px 44px rgb(0 0 0 / 0.35);
    padding: 1rem 1.1rem;
    z-index: 40;
  }
  h2 {
    font-size: 1.15rem;
    margin-bottom: 0.6rem;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.55rem;
    font-size: 0.88rem;
  }
  li {
    display: grid;
    grid-template-columns: 10px 1fr;
    gap: 0.65rem;
    align-items: start;
    line-height: 1.35;
  }
  li::before {
    content: '';
    width: 9px;
    height: 9px;
    border-radius: 50%;
    margin-top: 0.35rem;
    background: var(--ok);
  }
  li.warn::before {
    background: var(--warn);
  }
  b {
    font-weight: 600;
  }
  small {
    display: block;
    color: var(--ink-muted);
    font-size: 0.82rem;
    margin-top: 0.1rem;
  }
  .link {
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
    font-size: 0.82rem;
    text-decoration: underline;
    margin-top: 0.15rem;
    margin-right: 0.6rem;
  }
  .link[disabled] {
    opacity: 0.5;
    cursor: default;
  }
  .link.danger {
    color: var(--bad);
  }
  .ver {
    margin: 0.8rem 0 0;
    font-size: 0.75rem;
  }
</style>
