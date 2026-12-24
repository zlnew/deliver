/** One frame of an event stream. `id` is null when the frame has no id line, and '' when it has an
 *  empty one, which means "from the beginning" (REST contract §6.4). A frame without both is a
 *  comment: the keepalive. */
export interface Frame {
  id: string | null;
  data: string | null;
}

/** Reads `text/event-stream`. EventSource cannot send the access token, so this does its work. */
export class SseParser {
  #rest = '';
  #id: string | null = null;
  #data: string[] = [];
  #lines = 0;

  constructor(private readonly frame: (frame: Frame) => void) {}

  /** Chunks may end anywhere. What was not closed by a blank line is never reported. */
  push(chunk: string): void {
    this.#rest += chunk;
    for (;;) {
      const end = /\r\n|\n|\r/.exec(this.#rest);
      // A CR at the very end may be the first half of CRLF.
      if (!end || (end[0] === '\r' && end.index === this.#rest.length - 1)) return;
      this.#line(this.#rest.slice(0, end.index));
      this.#rest = this.#rest.slice(end.index + end[0].length);
    }
  }

  #line(line: string): void {
    if (line === '') {
      if (this.#lines) this.frame({ id: this.#id, data: this.#data.length ? this.#data.join('\n') : null });
      this.#id = null;
      this.#data = [];
      this.#lines = 0;
      return;
    }
    this.#lines += 1;
    const colon = line.indexOf(':');
    const name = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (name === 'id') this.#id = value;
    if (name === 'data') this.#data.push(value);
  }
}
