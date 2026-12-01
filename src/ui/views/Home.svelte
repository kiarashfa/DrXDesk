<script>
  import EmptyState from '../components/EmptyState.svelte';

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
</script>

<section aria-labelledby="home-h">
  <div class="head">
    <div>
      <h1 id="home-h">{greeting}, Dr. X</h1>
      <p class="lede">Rate films, add frames, release them to the site.</p>
    </div>
    <a class="btn primary big" href="#/new">Rate a new film</a>
  </div>

  <div class="stats">
    <a class="stat" href="#/drafts"><small>Drafts waiting</small><b>0</b><span>None yet</span></a>
    <a class="stat" href="#/release"
      ><small>Next release</small><b>0</b><span>Nothing to send</span></a
    >
    <div class="stat">
      <small>Frames to do</small><b>&ndash;</b><span>Rated films without frames</span>
    </div>
    <div class="stat">
      <small>Last release</small><b>&ndash;</b><span>None from this desk yet</span>
    </div>
  </div>

  <h2 class="sub">Frame to-do</h2>
  <p class="muted note">Only films you have rated that have no frames yet, newest first.</p>
  <EmptyState
    title="Nothing listed"
    text="Rated films without frames appear here, each with a shortcut to its frame sheet."
  />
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
  .stat span {
    color: var(--ink-muted);
    font-size: 0.86rem;
  }
  .sub {
    font-size: 1.5rem;
  }
  .note {
    margin: 0.2rem 0 1rem;
  }
  @media (max-width: 1100px) {
    .stats {
      grid-template-columns: repeat(2, 1fr);
    }
  }
</style>
