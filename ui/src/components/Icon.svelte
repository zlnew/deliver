<script lang="ts" module>
  const PATHS = {
    now: 'M8.800 12a3.200 3.200 0 1 0 6.400 0a3.200 3.200 0 1 0-6.400 0M12 3.500a8.500 8.500 0 1 1-8.500 8.500M5.500 6a.5.5 0 1 0 1 0a.5.5 0 1 0-1 0',
    plans: 'M12 3Q12.600 11.400 21 12Q12.600 12.600 12 21Q11.400 12.600 3 12Q11.400 11.400 12 3Z',
    records: 'M7.500 12a4.500 4.500 0 1 0 9 0a4.500 4.500 0 1 0-9 0M7.600 10.600C4.600 11.500 2.800 12.600 3 13.600c.3 1.600 4.700 2 9.800.9s9-3.200 8.700-4.800c-.2-1-2.200-1.400-5.200-1.200',
    beacons: 'M10.200 12a1.800 1.800 0 1 0 3.600 0a1.800 1.800 0 1 0-3.600 0M8.300 15.700a5.200 5.200 0 0 1 0-7.400M15.700 8.300a5.200 5.200 0 0 1 0 7.400M5.300 18.700a9.500 9.500 0 0 1 0-13.400M18.700 5.300a9.500 9.500 0 0 1 0 13.400',
    find: 'M4.500 10.500a6 6 0 1 0 12 0a6 6 0 1 0-12 0M15 15l5 5',
    fly: 'M5 12h13M12.500 6.500L18 12l-5.500 5.500',
    close: 'M7 7l10 10M17 7L7 17',
    run: 'M8 5l11 7-11 7z',
    stop: 'M8 5v14M16 5v14',
    help: 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M9.700 9.700a2.400 2.400 0 1 1 3.500 2.100c-.8.4-1.200.9-1.200 1.700M12 16.300v.4',
  } as const;
</script>

<script lang="ts">
  let { name, size = 20 }: { name: keyof typeof PATHS; size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>

<style>
  svg { flex: none; display: block; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
</style>
