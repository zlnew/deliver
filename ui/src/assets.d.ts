declare module '*.css';
/** For plain `tsc`. svelte-check reads the real component types instead. */
declare module '*.svelte' {
  import type { Component } from 'svelte';
  const component: Component;
  export default component;
}
