import { tick } from 'svelte';

/** Moves the focus to the title of the page, without scrolling. */
export async function focusTitle(): Promise<void> {
  await tick();
  document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
}

export function clock(time: number): string {
  const at = new Date(time);
  const hour = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? `today at ${hour}` : `${at.toLocaleDateString(undefined, { dateStyle: 'medium' })} at ${hour}`;
}

/** One short sentence about what just happened. */
export const toast = $state({ text: '' });
let gone: ReturnType<typeof setTimeout> | undefined;
export function say(text: string): void {
  clearTimeout(gone);
  toast.text = text;
  gone = setTimeout(() => (toast.text = ''), 5000);
}
