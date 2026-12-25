/** The mark "First light": a dark planet with a thin edge of light, and the star that rises behind it.
 *  Small sizes have a thicker edge and a larger star, or nothing of them would be seen. */
export const BRAND_BOX = 64;
export const BRAND_COLOR = '#d4b85e';
export const BRAND_CANVAS = '#090908';

type Circle = readonly [x: number, y: number, r: number];
export interface Brand {
  /** The first circle without the second one. */
  ring: readonly [Circle, Circle];
  star: Circle;
}
const LARGE: Brand = { ring: [[29, 35, 24], [27.2, 36.8, 20.6]], star: [46.5, 17.5, 10.5] };
const SMALL: Brand = { ring: [[28, 36, 26], [26.2, 37.8, 20.4]], star: [47, 17, 13] };
export const brandFor = (size: number): Brand => (size > 32 ? LARGE : SMALL);

const circle = ([x, y, r]: Circle, turn: 0 | 1): string => `M${x - r} ${y}a${r} ${r} 0 1 ${turn} ${2 * r} 0a${r} ${r} 0 1 ${turn} ${-2 * r} 0Z`;
export const brandPath = (size: number): string => {
  const { ring: [edge, shade], star } = brandFor(size);
  return circle(edge, 0) + circle(shade, 1) + circle(star, 0);
};
