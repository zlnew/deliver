/** If the window or the person asks for something. Whoever reads it gets what is true now, and hears when
 *  it changes. */
class Media {
  #changed = $state(0);
  readonly #media: MediaQueryList;
  constructor(query: string) {
    this.#media = matchMedia(query);
    this.#media.addEventListener('change', () => (this.#changed += 1));
  }
  get current(): boolean {
    void this.#changed;
    return this.#media.matches;
  }
}
/** From here on the menu is at the top. The same number is in the styles. */
export const wide = new Media('(min-width: 900px)');
/** The map has less on it. The same number is in hole.ts. */
export const tiny = new Media('(width < 620px)');
export const calm = new Media('(prefers-reduced-motion: reduce)');
