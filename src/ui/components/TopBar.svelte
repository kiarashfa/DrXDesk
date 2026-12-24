<script>
  import HealthPanel from './HealthPanel.svelte';
  import { THEMES, applyTheme, readTheme } from '../lib/theme.js';

  /** @type {{ route: string, health: object | null, healthError: string, onrefresh?: () => void }} */
  let { route, health, healthError, onrefresh } = $props();

  const LINKS = [
    ['new', 'New film'],
    ['drafts', 'Drafts'],
    ['release', 'Release'],
  ];
  const LABEL = { light: 'Light', dark: 'Dark', matrix: 'Matrix' };

  let theme = $state(readTheme());
  let open = $state(false);
  let root;

  function setTheme(t) {
    theme = t;
    applyTheme(t);
  }

  // One status for the dot: problems with a repo or a key show amber.
  let status = $derived.by(() => {
    if (healthError) return 'bad';
    if (!health) return 'wait';
    const repoOk = health.repos.every((r) => r.ok) && health.problems.length === 0;
    const keysOk = health.keys.tmdb && health.keys.omdb;
    const spaceOk = !(health.disk ?? []).some((d) => d.low);
    const cacheOk = health.omdb?.cache?.present !== false;
    const sizeOk = !health.meter?.warn && !health.meter?.packWarn;
    return repoOk && keysOk && spaceOk && cacheOk && sizeOk ? 'ok' : 'warn';
  });

  function onWindowClick(e) {
    if (open && root && !root.contains(e.target)) open = false;
  }
  function onKey(e) {
    if (e.key === 'Escape') open = false;
  }
</script>

<svelte:window onclick={onWindowClick} onkeydown={onKey} />

<header class="top">
  <a class="brand" href="#/" aria-label="DrX Desk, home">
    <img src="./favicon.svg" alt="" width="28" height="28" />
    <span>Dr<em>X</em> Desk</span>
  </a>
  <nav aria-label="Sections">
    {#each LINKS as [key, label] (key)}
      <a href="#/{key}" aria-current={route === key ? 'page' : undefined}>{label}</a>
    {/each}
  </nav>
  <div class="health" bind:this={root}>
    <button
      class="dot-btn"
      aria-expanded={open}
      aria-controls="health-panel"
      title="Health"
      onclick={() => (open = !open)}
    >
      <i class="dot {status}"></i>
      <span class="sr-only">Health</span>
    </button>
    {#if open}
      <HealthPanel {health} error={healthError} {onrefresh} />
    {/if}
  </div>
  <div class="theme-switch" role="group" aria-label="Theme">
    {#each THEMES as t (t)}
      <button aria-pressed={theme === t} onclick={() => setTheme(t)}>{LABEL[t]}</button>
    {/each}
  </div>
</header>

<style>
  .top {
    position: sticky;
    top: 0;
    z-index: 30;
    display: flex;
    align-items: center;
    gap: 1.2rem;
    padding: 0.75rem 1.6rem;
    background: color-mix(in srgb, var(--bg) 88%, transparent);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--border);
  }
  /* The logo stands on the line of the letters. */
  .brand {
    display: inline-flex;
    align-items: baseline;
    gap: 7px;
    font: 500 25px/1 var(--font-display);
    letter-spacing: 0.01em;
    white-space: nowrap;
    text-decoration: none;
    border-radius: 6px;
    padding: 0.1rem 0.2rem;
  }
  .brand em {
    color: var(--accent);
    font-style: normal;
  }
  nav {
    display: flex;
    gap: 0.3rem;
    margin-left: auto;
  }
  nav a {
    border: 1px solid transparent;
    padding: 0.4rem 0.9rem;
    border-radius: 999px;
    color: var(--ink-muted);
    font-weight: 500;
    text-decoration: none;
  }
  nav a:hover {
    color: var(--ink);
  }
  nav a[aria-current='page'] {
    border-color: var(--border-strong);
    color: var(--ink);
    background: var(--bg-panel);
  }
  .health {
    position: relative;
  }
  .dot-btn {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: 1px solid var(--border-strong);
    background: var(--bg-panel);
    cursor: pointer;
    display: grid;
    place-items: center;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--ink-faint);
  }
  .dot.ok {
    background: var(--ok);
  }
  .dot.warn {
    background: var(--warn);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--warn) 25%, transparent);
  }
  .dot.bad {
    background: var(--bad);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--bad) 25%, transparent);
  }
  .theme-switch {
    display: inline-flex;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    padding: 2px;
    gap: 2px;
  }
  .theme-switch button {
    border: 0;
    background: none;
    border-radius: 999px;
    padding: 0.2em 0.7em;
    cursor: pointer;
    font-size: 0.8rem;
    color: var(--ink-muted);
  }
  .theme-switch button[aria-pressed='true'] {
    background: var(--accent);
    color: var(--bg);
  }
  @media (max-width: 760px) {
    .top {
      flex-wrap: wrap;
      padding: 0.6rem 1rem;
    }
    .brand {
      font-size: 1.3rem;
    }
    /* On a phone the logo would push the theme switch to a second row. */
    .brand img {
      display: none;
    }
    nav {
      order: 3;
      width: 100%;
      margin: 0;
    }
  }
</style>
