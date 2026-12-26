/** The name of the hole on the map. Here, because the code of the map comes later than the page. */
export const MIDDLE = 'middle';
/** Under this width the map has less on it. */
export const SMALL = 620;

/** From 0 at `a` to 1 at `b`, without a corner. */
export const smooth = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** Four rows of noise, the same every time. */
const NOISE = Array.from({ length: 4 }, (_, row) => {
  let s = 77 + row * 31;
  return Array.from({ length: 512 }, () => (s = (s * 16807) % 2147483647) / 2147483647);
});
const soft = (row: number, v: number): number => {
  const i = Math.floor(v);
  const from = NOISE[row]![i & 511]!;
  return from + (NOISE[row]![(i + 1) & 511]! - from) * smooth(0, 1, v - i);
};
/** Draws a black hole: the far half of its disc, bent up over the shadow, then the shadow, then the near
 *  half. `radius` is the radius of the shadow in CSS pixels, `tilt` how round the disc looks from here. */
const painted = new Map<string, HTMLCanvasElement>();
export function holeOf(radius: number, tilt = 0.3): HTMLCanvasElement {
  const key = `${radius}/${tilt}/${devicePixelRatio}`;
  let canvas = painted.get(key);
  // It takes long, so each one is painted once, and only copied after that.
  if (!canvas) {
    canvas = document.createElement('canvas');
    paintHole(canvas, radius, tilt);
    if (painted.size > 5) painted.clear();
    painted.set(key, canvas);
  }
  return canvas;
}
function paintHole(canvas: HTMLCanvasElement, radius: number, tilt: number): void {
  const density = Math.min(2, devicePixelRatio || 1);
  const width = Math.ceil(radius * 9.4);
  const height = Math.ceil(radius * Math.max(4.4, 9.4 * tilt));
  canvas.width = width * density;
  canvas.height = height * density;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const g = canvas.getContext('2d');
  if (!g) return;
  const image = g.createImageData(canvas.width, canvas.height);
  for (let row = 0; row < canvas.height; row += 1) for (let column = 0; column < canvas.width; column += 1) {
    const x = (column / density - width / 2) / radius;
    const y = (row / density - height / 2) / radius;
    const near = y > 0;
    const p = Math.hypot(x, y);
    const r = Math.hypot(x, y / tilt);
    let light = 0;
    if (r > 1.32 && r < 4.6) light = smooth(1.32, 1.6, r) * ((4.6 - r) / 3.28) ** 2.1 * (0.42 + 0.4 * soft(0, r * 17) + 0.28 * soft(1, r * 41) + 0.22 * soft(2, r * 6 + 40)) * (1 - (0.34 * x) / r);
    let halo = near ? 0 : light;
    if (p >= 0.97) {
      if (y < 0.12) {
        const up = smooth(0.12, -0.75, y);
        halo = Math.max(halo * (smooth(1.05, 1.75, p) * up + 1 - up), up * smooth(1, 1.1, p) * smooth(1.62, 1.12, p) * (0.45 + 0.27 * soft(3, p * 46)));
      }
      halo += Math.exp(-(((p - 1.035) / 0.02) ** 2)) * 0.75 * smooth(0.3, -0.25, y);
    }
    const shadow = smooth(1, 0.975, p) * (near ? smooth(1.62, 1.4, r) : 1);
    // One layer over the other, from the back to the front. The colours carry their own share of light.
    let [red, green, blue, cover] = [0, 0, 0, 0];
    const over = (cr: number, cg: number, cb: number, a: number): void => {
      red = cr * a + red * (1 - a);
      green = cg * a + green * (1 - a);
      blue = cb * a + blue * (1 - a);
      cover = a + cover * (1 - a);
    };
    const glow = (v: number): void => {
      const hot = v ** 1.5;
      over(200 + 55 * hot, 160 + 82 * hot, 88 + 126 * hot, 0.95 * v);
    };
    glow(Math.min(1, halo));
    over(5, 5, 4, shadow);
    if (near) glow(Math.min(1, light));
    if (!cover) continue;
    image.data.set([red / cover, green / cover, blue / cover, 255 * cover], (row * canvas.width + column) * 4);
  }
  g.putImageData(image, 0, 0);
}
