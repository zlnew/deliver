<script lang="ts">
  import { BRAND_BOX, BRAND_COLOR, brandPath } from '../lib/brand.ts';
  const SIZE = 22;
</script>

<svg width={SIZE} height={SIZE} viewBox="0 0 {BRAND_BOX} {BRAND_BOX}" fill={BRAND_COLOR} fill-rule="evenodd" aria-hidden="true"><path d={brandPath(SIZE)} /></svg>

<style>
  svg { flex: none; display: block; }
</style>
