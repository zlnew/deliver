/** The one brand mark: two offset bars cut on one diagonal, in a 28 by 28 box. The DOM, the
 *  favicons, the touch icon and the manifest icons are all drawn from these points. */
export const BRAND_COLOR = '#d4b85e';
export const BRAND_CANVAS = '#090908';
export const BRAND_BOX = 28;
export const BRAND_BARS: readonly (readonly (readonly [number, number])[])[] = [
  [[7, 4], [28, 4], [24, 12], [3, 12]],
  [[4, 16], [25, 16], [21, 24], [0, 24]],
];
export const brandPath = (): string =>
  BRAND_BARS.map((bar) => `M${bar.map((p) => p.join(' ')).join('L')}Z`).join('');
