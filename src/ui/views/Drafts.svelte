<script>
  import EmptyState from '../components/EmptyState.svelte';

  const KEY = 'drxdesk.drafts.view';
  let view = $state(read());

  function read() {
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
</script>

<section aria-labelledby="drafts-h">
  <h1 id="drafts-h">Drafts</h1>
  <p class="lede">Ready drafts go into the ratings file together, with a backup first.</p>
  <div class="bar">
    <div class="acts">
      <button class="btn primary big" disabled>Apply ready drafts</button>
      <button class="btn big" disabled>Undo last apply</button>
    </div>
    <div class="toggle" role="group" aria-label="View">
      <button aria-pressed={view === 'cards'} onclick={() => setView('cards')}>Cards</button>
      <button aria-pressed={view === 'list'} onclick={() => setView('list')}>List</button>
    </div>
  </div>
  <EmptyState
    title="No drafts yet"
    text="Saved films wait here until you apply them to the ratings file."
  />
</section>

<style>
  .bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    margin-bottom: 1.2rem;
    flex-wrap: wrap;
  }
  .acts {
    display: flex;
    gap: 0.6rem;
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
</style>
