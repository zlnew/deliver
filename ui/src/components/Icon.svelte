<script lang="ts" module>
  /** 16px line icons, 1.5 stroke. They grow with the text size. */
  const PATHS = {
    attention: 'M2 3h12v10H2zM8 5v4m0 1v1',
    specs: 'M3 1h7l3 3v11H3zM5 7h6M5 10h6',
    tasks: 'M1 4l2 2 3-4M8 4h7M1 11l2 2 3-4M8 11h7',
    ledger: 'M2 2h12v12H2zM5 2v12M7 6h5M7 9h5',
    pulse: 'M0 8h4l2-5 4 10 2-5h4',
    search: 'M11 6a5 5 0 1 1-10 0 5 5 0 0 1 10 0Zm-1 4 5 5',
    close: 'M3 3l10 10M13 3L3 13',
    back: 'M7 3L2 8l5 5M2 8h12',
    next: 'M9 3l5 5-5 5M14 8H2',
    down: 'M4 6l4 4 4-4',
    help: 'M15 8A7 7 0 1 1 1 8a7 7 0 0 1 14 0ZM6 6a2 2 0 1 1 2.6 1.9C8.200 8.100 8 8.400 8 9v.5M8 11v1',
    info: 'M15 8A7 7 0 1 1 1 8a7 7 0 0 1 14 0ZM8 7.500v4M8 4.500v1',
    check: 'M2 8l4 4 8-8',
    copy: 'M6 6h8v8H6zM10 3.500V2H2v8h1.500',
  } as const;
  export type IconName = keyof typeof PATHS;
</script>

<script lang="ts">
  let { name }: { name: IconName } = $props();
</script>

<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d={PATHS[name]} /></svg>

<style>
  svg { flex: none; display: block; width: 1rem; height: 1rem; }
</style>
