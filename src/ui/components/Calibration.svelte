<script>
  // Keeps the scale steady: your other films by the same director, and your films
  // whose total is closest to this one.
  import { fmtScore, totals } from '../lib/scores.js';

  /** @type {{ scores: (number|null)[], title: string, year: number|null, directors: string[], sameDirector: object[], rated: object[], excludeIds: number[] }} */
  let { scores, title, year, directors, sameDirector, rated, excludeIds } = $props();

  let t = $derived(totals(scores));
  let near = $derived.by(() => {
    if (!t.complete) return [];
    const others = rated
      .filter((r) => !r.skip && r.overall !== null && !r.ids.some((id) => excludeIds.includes(id)))
      .sort(
        (a, b) => Math.abs(a.overall - t.value) - Math.abs(b.overall - t.value) || b.line - a.line,
      )
      .slice(0, 5);
    return [...others, { me: true, title, year, scores, overall: t.value }].sort(
      (a, b) => b.overall - a.overall,
    );
  });
  const height = (v) => `h${v ?? 0}`;
</script>

<div class="card calib" aria-label="Calibration">
  <div>
    <h3>Same director{directors.length ? `: ${directors.join(', ')}` : ''}</h3>
    <ul>
      {#each sameDirector.slice(0, 6) as r (r.id)}
        <li>
          <span>{r.title} <span class="faint">{r.year}</span></span>
          <span class="dots" aria-hidden="true"
            >{#each r.scores as v, i (i)}{#if i === 5}<span></span>{/if}<i
                class="{i < 5 ? 'c' : 'f'} {height(v)}"
              ></i>{/each}</span
          >
          <b>{fmtScore(r.overall)}</b>
        </li>
      {:else}
        <li class="muted">No other rated films by this director.</li>
      {/each}
    </ul>
  </div>
  <div>
    <h3>Close in total</h3>
    <ul>
      {#each near as r, k (k)}
        <li class:me={r.me}>
          <span>{r.title} <span class="faint">{r.year ?? ''}</span></span>
          <span class="dots" aria-hidden="true"
            >{#each r.scores as v, i (i)}{#if i === 5}<span></span>{/if}<i
                class="{i < 5 ? 'c' : 'f'} {height(v)}"
              ></i>{/each}</span
          >
          <b>{fmtScore(r.overall)}</b>
        </li>
      {:else}
        <li class="muted">Score all ten parts to see your films with a similar total.</li>
      {/each}
    </ul>
  </div>
</div>

<style>
  .calib {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1.2rem;
  }
  h3 {
    font-size: 1.05rem;
    margin-bottom: 0.5rem;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.35rem;
    font-size: 0.86rem;
  }
  li {
    display: grid;
    grid-template-columns: 1fr auto auto;
    gap: 0.6rem;
    align-items: center;
  }
  li.me {
    font-weight: 600;
  }
  li.me b {
    text-decoration: underline;
  }
  b {
    font: 600 1rem var(--font-numeral);
    color: var(--accent);
    min-width: 2.2rem;
    text-align: right;
  }
  .dots {
    display: grid;
    grid-template-columns: repeat(5, 7px) 4px repeat(5, 7px);
    gap: 2px;
    align-items: end;
    height: 22px;
  }
  .dots i {
    display: block;
    border-radius: 1px;
  }
  .dots i.c {
    background: var(--content-c);
  }
  .dots i.f {
    background: var(--form-c);
  }
  .h0 {
    height: 4px;
  }
  .h1 {
    height: 7px;
  }
  .h2 {
    height: 11px;
  }
  .h3 {
    height: 15px;
  }
  .h4 {
    height: 18px;
  }
  .h5 {
    height: 22px;
  }
  @media (max-width: 760px) {
    .calib {
      grid-template-columns: 1fr;
    }
  }
</style>
