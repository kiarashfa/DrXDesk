<script>
  // Shown only in the online demo: a capsule at the bottom of the page (the same form as
  // the cookie bar of Dr. X Rates) saying what this is, with Reset and Got it. Got it hides
  // it until the next visit.
  import { resetDemo } from '../lib/api.js';

  const KEY = 'drxdesk.demo.bar';
  let shown = $state(true);
  let confirm = $state(false);
  try {
    shown = sessionStorage.getItem(KEY) !== 'hidden';
  } catch {
    // storage blocked: always shown
  }
  $effect(() => {
    document.documentElement.toggleAttribute('data-demo-bar', shown);
  });

  function hide() {
    shown = false;
    try {
      sessionStorage.setItem(KEY, 'hidden');
    } catch {
      // storage blocked: hidden for this page only
    }
  }
  async function reset() {
    await resetDemo();
    location.hash = '#/';
    location.reload();
  }
</script>

{#if shown}
  <div class="demo" role="region" aria-label="About this demo">
    <div class="demo-in">
      <p class="demo-text">
        <strong class="demo-lead">Demo</strong>
        It runs in your browser on a snapshot of Dr. X Rates. Nothing is published.
        <a class="demo-link" href="https://github.com/kiarashfa/DrXDesk" rel="noreferrer">Source</a>
      </p>
      <div class="demo-btns">
        {#if confirm}
          <button type="button" class="demo-b" onclick={reset}>Start over</button>
          <button type="button" class="demo-b" onclick={() => (confirm = false)}>Keep</button>
        {:else}
          <button type="button" class="demo-b" onclick={() => (confirm = true)}>Reset demo</button>
          <button type="button" class="demo-b" onclick={hide}>Got it</button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .demo {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 50;
    box-sizing: border-box;
    width: min(calc(100% - 24px), 880px);
    margin: 0 auto 14px;
    padding: 10px 20px;
    padding-bottom: calc(10px + env(safe-area-inset-bottom, 0px));
    border-radius: 22px;
    border-top: 3px solid var(--d-acc);
    background: var(--d-bg);
    color: var(--d-fg);
    font:
      400 13px / 1.4 system-ui,
      -apple-system,
      'Segoe UI',
      Roboto,
      sans-serif;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
    animation: demo-in 0.8s cubic-bezier(0.2, 0.8, 0.2, 1);
    --d-bg: #332c22;
    --d-fg: #ecebe8;
    --d-acc: var(--accent);
    --d-line: rgba(236, 235, 232, 0.4);
  }
  :global(:root[data-theme='light']) .demo {
    --d-bg: #f2eee6;
    --d-fg: #070706;
    --d-line: rgba(7, 7, 6, 0.4);
  }
  @keyframes demo-in {
    from {
      transform: translateY(110%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .demo {
      animation: none;
    }
  }
  @media print {
    .demo {
      display: none;
    }
  }
  .demo-in {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .demo-text {
    flex: 1;
    margin: 0;
  }
  .demo-lead {
    display: block;
    margin-bottom: 1px;
    color: var(--d-acc);
    font-size: 0.78em;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }
  .demo-link {
    color: var(--d-acc);
    text-decoration: underline;
    text-underline-offset: 2px;
    white-space: nowrap;
  }
  .demo-btns {
    display: flex;
    flex: none;
    gap: 8px;
  }
  .demo-b {
    min-height: 31px;
    min-width: 90px;
    padding: 0 14px;
    border: 1px solid var(--d-line);
    border-radius: 999px;
    background: transparent;
    color: var(--d-fg);
    font:
      600 13px system-ui,
      -apple-system,
      'Segoe UI',
      Roboto,
      sans-serif;
    cursor: pointer;
  }
  .demo-b:hover {
    filter: brightness(1.12);
  }
  .demo-b:focus-visible,
  .demo-link:focus-visible {
    outline: 2px solid var(--d-acc);
    outline-offset: 2px;
  }
  /* Keep the end of the page and the notices clear of the capsule. */
  :global(html[data-demo-bar] body) {
    padding-bottom: 96px;
  }
  :global(html[data-demo-bar] .toast) {
    bottom: 104px;
  }
  @media (max-width: 640px) {
    .demo {
      border-radius: 20px;
    }
    .demo-in {
      flex-flow: row wrap;
      gap: 8px;
    }
    .demo-text {
      flex: 1 1 100%;
    }
    .demo-lead {
      display: inline;
      margin: 0 0.3em 0 0;
      font-size: inherit;
      letter-spacing: normal;
      text-transform: none;
    }
    .demo-btns {
      width: 100%;
    }
    .demo-b {
      flex: 1;
      min-width: 0;
      min-height: 34px;
    }
    :global(html[data-demo-bar] body) {
      padding-bottom: 140px;
    }
    :global(html[data-demo-bar] .toast) {
      bottom: 150px;
    }
  }
</style>
