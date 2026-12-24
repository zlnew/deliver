<script lang="ts">
  import { BRAND_BOX, BRAND_COLOR, brandPath } from '../lib/brand.ts';
  let { size = 20 }: { size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 {BRAND_BOX} {BRAND_BOX}" fill={BRAND_COLOR} aria-hidden="true"><path d={brandPath()} /></svg>

<style>
  svg { flex: none; display: block; }
</style>
