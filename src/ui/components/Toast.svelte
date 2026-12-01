<script>
  import { toast } from '../lib/toast.svelte.js';
</script>

<div class="toast" class:shown={toast.shown} role="status" aria-live="polite">{toast.text}</div>

<style>
  .toast {
    position: fixed;
    left: 50%;
    bottom: 24px;
    transform: translate(-50%, 20px);
    opacity: 0;
    background: var(--ink);
    color: var(--bg);
    padding: 0.55em 1em;
    border-radius: 999px;
    font-size: 0.9rem;
    transition:
      opacity 0.2s,
      transform 0.2s var(--ease-out);
    pointer-events: none;
    z-index: 100;
  }
  .toast.shown {
    opacity: 1;
    transform: translate(-50%, 0);
  }
</style>
