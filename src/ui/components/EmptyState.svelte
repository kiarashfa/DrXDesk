<script>
  /** @type {{ title: string, text: string, children?: import('svelte').Snippet }} */
  let { title, text, children } = $props();
</script>

<div class="empty">
  <h2>{title}</h2>
  <p class="muted">{text}</p>
  {#if children}<div class="actions">{@render children()}</div>{/if}
</div>

<style>
  .empty {
    display: grid;
    justify-items: center;
    text-align: center;
    gap: 0.4rem;
    padding: 2.6rem 1.4rem;
    border: 1px dashed var(--border-strong);
    border-radius: 16px;
    background: var(--bg-panel);
  }
  h2 {
    font-size: 1.45rem;
  }
  p {
    margin: 0;
    max-width: 46ch;
  }
  .actions {
    margin-top: 0.8rem;
    display: flex;
    gap: 0.6rem;
  }
</style>
