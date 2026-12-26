/** One line or one spot of a picture. The colours are here too, so a picture is only a list of these. */
export interface Shape {
  d: string;
  /** Fill, stroke, its width, and dashes. */
  f?: string; s?: string; w?: number; a?: string;
  /** Opacity, and where it stands. */
  o?: number; t?: string;
  /** It flashes once, and again when this changes. */
  flash?: string;
}
export const LIT = '#e3cf98';
export const PALE = '#cfc9bb';
export const DIM = '#a49f94';
export const DARK = '#0d0d0b';
const RED = '#d96b62';
/** The look of something dark: a planet, a star before its first proof. */
export const BODY = { f: DARK, s: '#6f6a5f' };
export const BLACK = '#060605';
export const ECLIPSED = { f: BLACK, s: RED };

export const oval = (x: number, y: number, rx: number, ry = rx): string => `M${x + rx} ${y}a${rx} ${ry} 0 1 1 ${-2 * rx} 0a${rx} ${ry} 0 1 1 ${2 * rx} 0Z`;
/** The lit part of a globe, like the phases of the moon. */
export const phase = (share: number, r: number): string => {
  const p = Math.max(0.09, Math.min(0.93, share));
  return `M0 ${-r}A${r} ${r} 0 0 1 0 ${r}A${Math.abs(1 - 2 * p) * r} ${r} 0 0 ${p < 0.5 ? 0 : 1} 0 ${-r}Z`;
};
/** The specks of a nebula. */
export const dust = (wide: number, high: number, big: number): string =>
  [[-11, 5, 1], [-7, -9, 1.3], [1, -13, 0.8], [9, -8, 1.5], [13, 2, 1], [7, 10, 1.2], [-3, 13, 0.8], [-13, -3, 0.7], [2, 1, 1.1], [-4, 4, 0.7], [5, -3, 0.7]].map(([x, y, r]) => oval(x! * wide, y! * high, r! * big)).join('');

export type Glow = 'dark' | 'lit' | 'eclipsed' | 'eyes' | 'over';
/** A small satellite, always the same one. Only its light changes. */
export function craft(glow: Glow, lines: string, [x, y, r]: [number, number, number], [w, bad]: [number, number], skin: string, t = ''): Shape[] {
  const s = glow === 'lit' || glow === 'eyes' ? LIT : DIM;
  return [
    { d: lines, s, w, t },
    { d: oval(x, y, r), f: DARK, s, w, t, ...(glow === 'eclipsed' ? { ...ECLIPSED, w: bad } : {}) },
    ...(glow === 'lit' ? [{ d: oval(x, y, r), f: skin, t }] : glow === 'eyes' ? [{ d: phase(0.34, r), f: skin, t: `${t}translate(${x} ${y})rotate(-42)` }] : []),
  ];
}
