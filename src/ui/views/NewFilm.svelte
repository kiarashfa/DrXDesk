<script>
  import EmptyState from '../components/EmptyState.svelte';

  const STEPS = [
    ['Find', 'Search TMDB'],
    ['Score', 'Ten parts'],
    ['Frames', 'Optional'],
    ['Save', 'Draft and post'],
  ];
</script>

<section aria-labelledby="new-h">
  <h1 id="new-h">New film</h1>
  <p class="lede">Nothing is written to the ratings until you apply the draft.</p>

  <div class="flow-nav">
    <button class="btn big" disabled>&larr; Back</button>
    <ol class="stepper">
      {#each STEPS as [label, sub], i (label)}
        <li aria-current={i === 0 ? 'step' : undefined}>
          <span class="num">{i + 1}</span><span><b>{label}</b><small>{sub}</small></span>
        </li>
      {/each}
    </ol>
    <button class="btn primary big" disabled>Continue &rarr;</button>
  </div>

  <EmptyState
    title="Find a film"
    text="Search TMDB by title, with an optional year, then score it in ten parts."
  />
</section>

<style>
  .flow-nav {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 0.8rem;
    align-items: center;
    margin: 0 0 1.6rem;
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
  b {
    display: block;
    color: var(--ink);
    font-weight: 600;
  }
  small {
    font-size: 0.78rem;
  }
  @media (max-width: 1100px) {
    .flow-nav {
      grid-template-columns: 1fr 1fr;
    }
    .stepper {
      grid-column: 1 / -1;
      grid-row: 1;
    }
    .flow-nav > .btn:last-child {
      justify-self: end;
    }
  }
  @media (max-width: 760px) {
    .stepper {
      grid-auto-flow: row;
    }
  }
</style>
