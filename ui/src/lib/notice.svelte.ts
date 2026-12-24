import { untrack } from 'svelte';
import { connection } from './connection.svelte.ts';

export type Notice = 'Updating' | 'Reconnecting' | 'Offline' | 'Out of date';
/** Loading that is over at once is not worth a word. */
const DELAY_MS = 150;
/** Once a word is there, it stays long enough to be read as a word and not as a flash. */
const HOLD_MS = 450;

const WHY: Partial<Record<Notice, string>> = {
  Updating: 'Updating. This works again in a moment.',
  Reconnecting: 'Reconnecting. This works again right after.',
  Offline: 'You are offline. This works when you are back.',
};

/** What the screen says about the connection. Null while everything works: then it says nothing. */
class NoticeState {
  shown = $state<Notice | null>(null);
  /** Somebody closed the message. The word in the top bar stays. */
  closed = $state(false);
  #since = 0;
  #others = $state(0);

  /** Something on the page explains the state itself. Called from an effect, returns the end of it. */
  speakInstead(): () => void {
    untrack(() => (this.#others += 1));
    return () => untrack(() => (this.#others -= 1));
  }
  /** Whether the message over the page is needed. */
  get message(): boolean {
    return this.shown !== null && this.shown !== 'Updating' && !this.closed && this.#others === 0;
  }

  readonly #due: Notice | null = $derived(
    connection.status === 'Syncing' ? 'Updating' : connection.status !== 'Live' ? connection.status : connection.staleSince ? 'Out of date' : null,
  );
  /** Why an action is off. A page that is out of date can still be decided on. */
  get why(): string {
    return this.shown && !connection.canWrite ? (WHY[this.shown] ?? '') : '';
  }
  /** Called from an effect: follows the connection, without flicker. */
  follow(active: boolean): (() => void) | undefined {
    const due = active ? this.#due : null;
    if (due === this.shown) return undefined;
    const held = this.shown === 'Updating' ? HOLD_MS - (Date.now() - this.#since) : 0;
    const timer = setTimeout(() => {
      this.shown = due;
      this.closed = false;
      this.#since = Date.now();
    }, due === 'Updating' ? DELAY_MS : Math.max(0, held));
    return () => clearTimeout(timer);
  }
}
export const notice = new NoticeState();
