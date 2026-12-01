<script>
  /** @type {{ health: object | null, error: string }} */
  let { health, error } = $props();

  const repoLine = (r) =>
    r.ok
      ? `${r.branch ?? 'no branch'} · ${r.changes ? `${r.changes} changed file${r.changes > 1 ? 's' : ''}` : 'clean'}` +
        (r.upstream ? ` · ${r.ahead} ahead, ${r.behind} behind ${r.upstream}` : ' · no upstream')
      : r.error;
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
      <li class:warn={!health.keys.tmdb}>
        <span
          ><b>TMDB key</b><small
            >{health.keys.tmdb ? 'present' : 'missing from DrXRates/.env'}</small
          ></span
        >
      </li>
      <li class:warn={!health.keys.omdb}>
        <span
          ><b>OMDb key</b><small
            >{health.keys.omdb ? 'present' : 'missing from DrXRates/.env'}</small
          ></span
        >
      </li>
      <li class="warn">
        <span>
          <b>OMDb cache</b>
          <small
            >DrXRates/data/cache/omdb exists only on this computer. Back it up: rebuilding it costs
            about 21 days of the free quota.</small
          >
        </span>
      </li>
      <li>
        <span>
          <b>Git writes</b>
          <small
            >{health.gitWrite
              ? 'on: Commit and Push buttons work'
              : 'off: rehearsal mode, commits and pushes are refused'}</small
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
    width: min(380px, calc(100vw - 2rem));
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
  .ver {
    margin: 0.8rem 0 0;
    font-size: 0.75rem;
  }
</style>
