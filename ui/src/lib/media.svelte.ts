/** If the window or the person asks for something. Whoever reads it hears when it changes. */
class Media {
  current = $state(false);
  constructor(query: string) {
    const media = matchMedia(query);
    this.current = media.matches;
    media.addEventListener('change', () => (this.current = media.matches));
  }
}
/** From here on the menu is at the top. The same number is in the styles. */
export const wide = new Media('(min-width: 900px)');
/** The map has less on it. The same number is in hole.ts. */
export const tiny = new Media('(width < 620px)');
export const calm = new Media('(prefers-reduced-motion: reduce)');
