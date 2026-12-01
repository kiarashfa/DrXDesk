<script>
  /** Content (blue) and form (red) pentagons from ten scores; gaps count as 0. */
  /** @type {{ scores: (number|null)[], size?: number }} */
  let { scores, size = 96 } = $props();
  const GAP = 12;
  let r = $derived(size / 2 - 6);
  const pt = (cx, cy, i, v, rad) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
    return `${(cx + Math.cos(a) * rad * v).toFixed(1)},${(cy + Math.sin(a) * rad * v).toFixed(1)}`;
  };
  const ring = (cx, k, rad) => [0, 1, 2, 3, 4].map((i) => pt(cx, size / 2, i, k, rad)).join(' ');
  const shape = (cx, vals, rad) =>
    vals.map((v, i) => pt(cx, size / 2, i, (v ?? 0) / 5, rad)).join(' ');
  let centers = $derived([size / 2, size * 1.5 + GAP]);
</script>

<svg
  class="penta"
  viewBox="0 0 {size * 2 + GAP} {size}"
  width={size * 2 + GAP}
  height={size}
  role="img"
  aria-label="Content and form shapes"
>
  {#each centers as cx, h (cx)}
    {#each [0.2, 0.4, 0.6, 0.8, 1] as k (k)}
      <polygon class="grid" points={ring(cx, k, r)} />
    {/each}
    <polygon
      class="shape {h === 0 ? 'content' : 'form'}"
      points={shape(cx, scores.slice(h * 5, h * 5 + 5), r)}
    />
  {/each}
</svg>

<style>
  .penta {
    display: block;
    max-width: 100%;
    height: auto;
  }
  .grid {
    fill: none;
    stroke: var(--border-strong);
    stroke-width: 1;
  }
  .shape.content {
    fill: color-mix(in srgb, var(--content-c) 28%, transparent);
    stroke: var(--content-c);
    stroke-width: 2;
  }
  .shape.form {
    fill: color-mix(in srgb, var(--form-c) 28%, transparent);
    stroke: var(--form-c);
    stroke-width: 2;
  }
</style>
