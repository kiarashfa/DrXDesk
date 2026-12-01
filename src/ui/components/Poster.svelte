<script>
  import { poster } from '../lib/scores.js';

  /** @type {{ path: string | null, size?: string, alt?: string, cls?: string }} */
  let { path, size = 'w185', alt = '', cls = '' } = $props();
  let failed = $state(false);
  let src = $derived(poster(path, size));
</script>

{#if src && !failed}
  <img class="poster {cls}" {src} {alt} loading="lazy" onerror={() => (failed = true)} />
{:else}
  <div class="poster none {cls}" role="img" aria-label={alt || 'No poster'}></div>
{/if}

<style>
  .poster {
    display: block;
    width: 100%;
    aspect-ratio: 2 / 3;
    border-radius: 6px;
    object-fit: cover;
    background: linear-gradient(160deg, var(--bg-raised), var(--border));
  }
</style>
