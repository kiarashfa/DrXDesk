<script>
  // Ten scores, keyboard first. Each part is a row of 0 to 5 buttons with a hidden
  // input that holds the keyboard focus:
  //   0-5       fills the part and moves to the next
  //   6-9, a-z  refused
  //   Backspace clears the part, or steps back when it is already empty
  //   Delete    clears the part
  //   arrows, Home, End   move between parts
  //   paste     ten digits (spaces, pipes, commas, even a whole post line) fill from here
  import { ALL_KEYS } from '../lib/scores.js';

  /** @type {{ scores: (number|null)[], previous?: (number|null)[] | null, onchange?: (s: (number|null)[]) => void }} */
  let { scores = $bindable(), previous = null, onchange = () => {} } = $props();

  const inputs = [];
  let refused = $state(-1);

  function set(i, v) {
    const next = scores.slice();
    next[i] = v;
    scores = next;
    onchange(next);
  }
  export function focus(i = 0) {
    inputs[Math.max(0, Math.min(9, i))]?.focus();
  }
  function onKey(i, e) {
    const k = e.key;
    if (/^[0-5]$/.test(k)) {
      e.preventDefault();
      set(i, Number(k));
      focus(i + 1);
    } else if (/^[6-9]$/.test(k)) {
      e.preventDefault();
      refused = i;
      setTimeout(() => (refused = -1), 300);
    } else if (k === 'Backspace') {
      e.preventDefault();
      if (scores[i] !== null) set(i, null);
      else if (i > 0) {
        set(i - 1, null);
        focus(i - 1);
      }
    } else if (k === 'Delete') {
      e.preventDefault();
      set(i, null);
    } else if (k === 'ArrowRight' || k === 'ArrowDown') {
      e.preventDefault();
      focus(i + 1);
    } else if (k === 'ArrowLeft' || k === 'ArrowUp') {
      e.preventDefault();
      focus(i - 1);
    } else if (k === 'Home') {
      e.preventDefault();
      focus(0);
    } else if (k === 'End') {
      e.preventDefault();
      focus(9);
    } else if (k.length === 1 && !e.ctrlKey && !e.metaKey && k !== '/') {
      e.preventDefault();
    }
  }
  function onInput(i, e) {
    // Text that arrives without a key press (IME, dictation): keep one digit 0-5.
    const d = (e.target.value.match(/[0-5]/g) ?? []).pop();
    e.target.value = '';
    if (d !== undefined) {
      set(i, Number(d));
      focus(i + 1);
    }
  }
  function onPaste(i, e) {
    const text = e.clipboardData?.getData('text') ?? '';
    // A whole post may be pasted: skip the title and hashtag lines, the "R:" line, the
    // [year] and the "~ average" after each half, and keep the part scores.
    const cleaned = text
      .split(/\r?\n/)
      .filter((l) => !/^\s*(#|R:)/.test(l))
      .join(' ')
      .replace(/\[\d{4}\]/g, ' ')
      .replace(/~\s*[\d.]+/g, ' ')
      .replace(/[CF]:/g, ' ');
    const digits = (cleaned.match(/[0-5]/g) ?? []).slice(0, 10 - i);
    if (digits.length < 2) return;
    e.preventDefault();
    const next = scores.slice();
    digits.forEach((d, k) => (next[i + k] = Number(d)));
    scores = next;
    onchange(next);
    focus(Math.min(9, i + digits.length));
  }
  function pick(i, v) {
    set(i, v);
    focus(Math.min(9, i + 1));
  }
  const avgLabel = { content: 'Content', form: 'Form' };
</script>

<div class="halves">
  {#each ['content', 'form'] as half, h (half)}
    <div class="card half {half}">
      <h2>{avgLabel[half]}</h2>
      {#each ALL_KEYS.slice(h * 5, h * 5 + 5) as c, k (c.key)}
        {@const i = h * 5 + k}
        <div class="crit">
          <div class="lbl"><label for="score-{i}">{c.short}</label><span>{c.label}</span></div>
          <div class="seg" class:refused={refused === i} role="group" aria-label={c.label}>
            {#each [0, 1, 2, 3, 4, 5] as v (v)}
              <button
                type="button"
                tabindex="-1"
                aria-pressed={scores[i] === v}
                class:fill={scores[i] !== null && v < scores[i]}
                class:was={previous && previous[i] === v && scores[i] !== v}
                onclick={() => pick(i, v)}>{v}</button
              >
            {/each}
            <input
              id="score-{i}"
              data-score={i}
              bind:this={inputs[i]}
              inputmode="numeric"
              autocomplete="off"
              aria-label="{c.label}: {scores[i] ?? 'empty'}"
              onkeydown={(e) => onKey(i, e)}
              oninput={(e) => onInput(i, e)}
              onpaste={(e) => onPaste(i, e)}
            />
          </div>
        </div>
      {/each}
    </div>
  {/each}
</div>

<style>
  .halves {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1.2rem;
  }
  h2 {
    font-size: 1.3rem;
    margin-bottom: 0.8rem;
  }
  .content h2 {
    color: var(--content-c);
  }
  .form h2 {
    color: var(--form-c);
  }
  .crit {
    display: grid;
    gap: 0.35rem;
    padding: 0.55rem 0;
    border-top: 1px solid var(--border);
  }
  .lbl {
    display: flex;
    justify-content: space-between;
    gap: 0.5rem;
    font-size: 0.86rem;
  }
  .lbl span {
    color: var(--ink-faint);
    font-size: 0.78rem;
    text-align: right;
  }
  .seg {
    position: relative;
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: 4px;
    border-radius: 10px;
  }
  .seg:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }
  .seg.refused {
    outline: 2px solid var(--bad);
    outline-offset: 3px;
  }
  .seg button {
    height: 38px;
    border-radius: 8px;
    border: 1px solid var(--border-strong);
    background: var(--bg-raised);
    cursor: pointer;
    font: 600 1rem var(--font-numeral);
    color: var(--ink-muted);
  }
  .seg button.was {
    outline: 2px dashed var(--ink-faint);
    outline-offset: -4px;
  }
  .content .seg button.fill {
    background: var(--content-bg);
  }
  .form .seg button.fill {
    background: var(--form-bg);
  }
  .content .seg button[aria-pressed='true'] {
    background: var(--content-c);
    border-color: var(--content-c);
    color: var(--bg);
  }
  .form .seg button[aria-pressed='true'] {
    background: var(--form-c);
    border-color: var(--form-c);
    color: var(--bg);
  }
  .seg input {
    position: absolute;
    inset: 0;
    opacity: 0;
    pointer-events: none;
    width: 100%;
  }
  @media (max-width: 760px) {
    .halves {
      grid-template-columns: 1fr;
    }
  }
</style>
