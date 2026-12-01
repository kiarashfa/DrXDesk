<script>
  import Pentagons from './Pentagons.svelte';
  import { postKit, totals } from '../lib/scores.js';
  import { copyText } from '../lib/toast.svelte.js';

  /** @type {{ scores: (number|null)[], year: number|null, tag: string, ontag?: (t: string) => void }} */
  let { scores, year, tag = $bindable(), ontag = () => {} } = $props();
  let text = $derived(postKit({ tag, year, scores }));
  let t = $derived(totals(scores));
  let lines = $derived(text.split('\n'));
</script>

<aside class="post" aria-label="Post preview">
  <div class="who">
    <span class="av">X</span><span><b>Dr. X</b><small>@DrXRates · preview</small></span>
  </div>
  <div class="ptext" data-testid="post-text">
    {#each lines as l, i (i)}
      <div
        class:c={l.startsWith('C:')}
        class:f={l.startsWith('F:')}
        class:r={l.startsWith('R:')}
        class:gap={!l}
      >
        {l}
      </div>
    {/each}
  </div>
  <div class="mini">
    <div class="c"><small>Content</small><b data-testid="total-content">{t.content}</b></div>
    <div class="f"><small>Form</small><b data-testid="total-form">{t.form}</b></div>
    <div class="o"><small>Overall</small><b data-testid="total-overall">{t.overall}</b></div>
  </div>
  <div class="shape"><Pentagons {scores} /></div>
  <div class="bar">
    <label for="post-tag" class="muted">Tag</label>
    <input id="post-tag" bind:value={tag} oninput={() => ontag(tag)} spellcheck="false" />
    <button class="btn" onclick={() => copyText(text)}>Copy</button>
  </div>
</aside>

<style>
  .post {
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 1rem;
    display: grid;
    gap: 0.7rem;
    align-content: start;
  }
  .who {
    display: flex;
    gap: 0.6rem;
    align-items: center;
  }
  .who b {
    display: block;
  }
  .who small {
    color: var(--ink-faint);
  }
  .av {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--bg);
    display: grid;
    place-items: center;
    font: italic 700 1rem var(--font-display);
    flex: none;
  }
  .ptext {
    font: 0.95rem/1.5 var(--font-ui);
  }
  .ptext .gap {
    height: 1.5em;
  }
  .ptext .c {
    color: var(--content-c);
  }
  .ptext .f {
    color: var(--form-c);
  }
  .ptext .r {
    font-weight: 700;
    color: var(--accent);
  }
  .mini {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    text-align: center;
    gap: 0.5rem;
  }
  .mini div {
    background: var(--bg);
    border-radius: 10px;
    padding: 0.4rem;
  }
  .mini small {
    display: block;
    font-size: 0.68rem;
    color: var(--ink-faint);
    text-transform: uppercase;
    letter-spacing: 0.1em;
  }
  .mini b {
    font: 600 1.3rem var(--font-numeral);
  }
  .mini .c b {
    color: var(--content-c);
  }
  .mini .f b {
    color: var(--form-c);
  }
  .mini .o b {
    color: var(--accent);
  }
  .shape {
    display: grid;
    place-items: center;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.85rem;
  }
  .bar input {
    flex: 1;
    min-width: 0;
    font: 0.85rem var(--font-mono);
    background: var(--bg);
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    padding: 0.35rem 0.5rem;
  }
</style>
