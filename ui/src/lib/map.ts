import { MIDDLE, SMALL, paintHole, smooth } from './hole.ts';
import type { Light } from './words.ts';

/** What goes round the hole. A star goes nearer and shines more with each proof. */
export type Body = { key: string } & (
  | { kind: 'star'; /** How much is proven, from 0 to 1. */ share: number; planets: Light[]; /** It needs somebody. */ calls: boolean }
  | { kind: 'nebula'; calls: boolean }
  | { kind: 'beacon'; light: Light }
);
export interface Scene {
  bodies: Body[];
  /** Stars that are all proven. One that was on the map falls in. */
  fell: Set<string>;
  /** How many are inside. */
  inside: number;
  /** Pulses go out from the middle. */
  pulses: boolean;
}
export interface Spot {
  key: string;
  x: number;
  y: number;
}

interface Flight {
  body: Body;
  angle: number;
  /** How far out it is now. It moves to where it belongs. */
  r: number;
  /** From 0, on its way round, to 1, inside the hole. */
  fall: number;
}
interface Place {
  flight: Flight;
  x: number;
  y: number;
  r: number;
  /** Behind the hole below 0, before it above. */
  depth: number;
  near: number;
  fade: number;
}

const TAU = Math.PI * 2;
const [INK, GOLD, DIM, RED, LIT, WHITE] = ['#ece8de', '#d4b85e', '#a49f94', '#d96b62', '#e3cf98', '#fff8e6'];
/** The flights of each map, so that a star is where it was when somebody comes back. */
const flying = new Map<string, Map<string, Flight>>();

/** A number from 0 to 1 that is always the same for the same name. */
function chance(name: string, turn = 0): number {
  let h = 2166136261 + turn * 7919;
  for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 13), 1540483477);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

type Pen = CanvasRenderingContext2D;
function disc(g: Pen, x: number, y: number, r: number, color: string, alpha = 1): void {
  g.globalAlpha = alpha;
  g.fillStyle = color;
  g.beginPath();
  g.arc(x, y, r, 0, 7);
  g.fill();
  g.globalAlpha = 1;
}
function ring(g: Pen, x: number, y: number, r: number, color: string, alpha: number, width: number): void {
  g.globalAlpha = alpha;
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  g.arc(x, y, r, 0, 7);
  g.stroke();
  g.globalAlpha = 1;
}
function glow(g: Pen, x: number, y: number, r: number, alpha: number): void {
  const light = g.createRadialGradient(x, y, 0, x, y, r);
  light.addColorStop(0, `rgba(255,226,160,${alpha})`);
  light.addColorStop(0.35, `rgba(255,226,160,${alpha * 0.3})`);
  light.addColorStop(1, 'rgba(255,226,160,0)');
  g.fillStyle = light;
  g.beginPath();
  g.arc(x, y, r, 0, 7);
  g.fill();
}
/** What needs somebody has a thin beam of white light. */
function beam(g: Pen, x: number, y: number, size: number, breath: number, alpha: number): void {
  const long = 30 * size * (0.82 + 0.18 * breath);
  g.save();
  g.translate(x, y);
  g.rotate(0.3);
  const light = g.createLinearGradient(0, -long, 0, long);
  light.addColorStop(0, 'rgba(255,250,238,0)');
  light.addColorStop(0.5, `rgba(255,250,238,${0.95 * breath * alpha})`);
  light.addColorStop(1, 'rgba(255,250,238,0)');
  g.fillStyle = light;
  g.beginPath();
  g.moveTo(0, -long);
  g.quadraticCurveTo(1.5 * size, 0, 0, long);
  g.quadraticCurveTo(-1.5 * size, 0, 0, -long);
  g.fill();
  g.restore();
  glow(g, x, y, 17 * size, 0.4 * breath * alpha);
}
/** A plan that nobody approved: there is something, but not a star yet. */
function cloud(g: Pen, x: number, y: number, r: number, time: number, alpha: number): void {
  const turn = time * 0.12;
  g.save();
  g.translate(x, y);
  g.rotate(-0.35);
  g.scale(1, 0.62);
  for (let i = 0; i < 7; i += 1) {
    const way = r * (0.35 + 1.05 * chance('n', i));
    glow(g, way * Math.cos(i * 2.4 + turn), way * Math.sin(i * 2.4 + turn), r * (1.1 + 0.9 * chance('m', i)), 0.13 * alpha);
  }
  g.restore();
  for (let i = 0; i < 9; i += 1) {
    const way = r * (0.3 + 1.5 * chance('k', i));
    const at = i * 1.9 + turn * 0.6;
    disc(g, x + way * Math.cos(at), y + way * 0.55 * Math.sin(at), Math.max(0.5, r * 0.035), '#ffe9bd', 0.65 * alpha);
  }
}

export interface SkyMap {
  show(scene: Scene): void;
  /** Somebody points at this one in a list. */
  light(key: string | null): void;
  /** The keyboard is on this one. */
  focus(key: string | null): void;
  /** Time stands still, or nothing may move at all. */
  hold(time: { still: boolean; calm: boolean }): void;
  stop(): void;
}

/** Draws the map. It decides nothing: it says what somebody points at and what they open. It draws only
 *  while it can be seen. When time stands still, or with less motion, it draws only what changes. */
export function startMap(canvas: HTMLCanvasElement, name: string, point: (at: Spot | null) => void, open: (key: string) => void): SkyMap {
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('This browser does not draw.');
  const g = pen;
  const flights = flying.get(name) ?? new Map<string, Flight>();
  flying.set(name, flights);

  let scene: Scene = { bodies: [], fell: new Set(), inside: 0, pulses: false };
  let [W, H, A, K, R, small] = [0, 0, 0, 0, 0, false];
  let still = false;
  let calm = false;
  let listed: string | null = null;
  let focused: string | null = null;
  /** What a finger pressed once. A finger can not point, so the second press opens it. */
  let held: string | null = null;
  let mouse: { x: number; y: number } | null = null;
  let hot: Spot | null = null;
  let places: Place[] = [];
  let inside: number | null = null;
  let speed = 1;
  let turned = 0;
  let wave = 1;
  /** Something in the picture is still changing by itself. */
  let moving = false;

  const hole = document.createElement('canvas');
  let painted = '';
  function measure(): void {
    const density = Math.min(2, devicePixelRatio || 1);
    [W, H] = [canvas.clientWidth, canvas.clientHeight];
    const [w, h] = [Math.round(W * density), Math.round(H * density)];
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    g.setTransform(density, 0, 0, density, 0, 0);
    small = W < SMALL;
    A = Math.max(1, Math.min(W / 2 - (small ? 18 : 40), 640));
    // A small screen looks from a bit higher, so the ways round do not lie on top of each other.
    K = Math.min(small ? 0.5 : 0.3, (H / 2 - 34) / A);
    R = scene.pulses ? (small ? 13 : 26) : small ? 20 : 44;
    // The picture of the hole takes long, so it is painted once for each shape.
    const tilt = Math.round(K * 50) / 50;
    if (painted !== `${R}/${tilt}/${density}`) paintHole(hole, R, tilt);
    painted = `${R}/${tilt}/${density}`;
  }
  /** How far out a body belongs. */
  function wayOf(body: Body, i: number): number {
    if (body.kind === 'beacon') return A * (0.5 + (0.42 * (i + 0.5)) / scene.bodies.length);
    const share = body.kind === 'star' ? body.share : 0;
    return A - (A - R * (small ? 4 : 4.9)) * share - chance(body.key, 1) * (small ? 16 : 44) * (1 - share * 0.5);
  }

  /** One step nearer. What is almost there is there, so that it comes to rest. */
  const near = (from: number, to: number, part: number, enough: number): number => (calm || Math.abs(to - from) < enough ? to : from + (to - from) * Math.min(1, part));
  function move(dt: number): void {
    const want = still ? 0 : hot ? 0.015 : mouse ? 0.35 : 1;
    speed = near(speed, want, dt * 5, 0.005);
    moving = !calm && (!still || speed > 0);
    const passed = calm ? 0 : dt * speed;
    turned += passed;
    const now = new Set<string>();
    places = [];
    const put = (flight: Flight): void => {
      const e = smooth(0, 1, flight.fall);
      const r = flight.r + (R * 1.1 - flight.r) * e;
      flight.angle += passed * 0.1 * ((A * 0.36) / Math.max(r, R * 1.5)) ** 1.5 * (1 + 3 * e);
      const depth = Math.sin(flight.angle);
      const front = (depth + 1) / 2;
      places.push({ flight, r, depth, near: 0.72 + 0.42 * front, fade: (0.5 + 0.5 * front) * (1 - smooth(0.8, 1, e)), x: W / 2 + r * Math.cos(flight.angle), y: H / 2 + r * K * depth });
    };
    scene.bodies.forEach((body, i) => {
      now.add(body.key);
      const to = wayOf(body, i);
      const flight = flights.get(body.key) ?? { body, angle: i * 2.39996 + chance(body.key) * 0.5, r: to, fall: 0 };
      flights.set(body.key, flight);
      flight.body = body;
      flight.r = near(flight.r, to, dt * 1.6, 0.1);
      flight.fall = calm ? 0 : Math.max(0, flight.fall - dt * 0.45);
      moving ||= flight.r !== to || flight.fall > 0;
      put(flight);
    });
    for (const [key, flight] of flights) {
      if (now.has(key)) continue;
      flight.fall += dt * 0.45;
      if (calm || !scene.fell.has(key) || flight.fall >= 1) {
        flights.delete(key);
        if (!calm && scene.fell.has(key)) wave = 0;
      } else {
        moving = true;
        flight.body = { key, kind: 'star', share: 1, planets: [], calls: false };
        put(flight);
      }
    }
    places.sort((a, b) => a.depth * a.r - b.depth * b.r);
    inside = near(inside ?? scene.inside, scene.inside, dt * 1.5, 0.01);
    if (wave < 1) wave += dt * 0.8;
    moving ||= !calm && (inside !== scene.inside || wave < 1);
  }

  const middle = (): Spot => ({ key: MIDDLE, x: W / 2, y: H / 2 + R });
  const spotOf = (key: string | null): Spot | null => {
    if (key === MIDDLE) return middle();
    const p = places.find((q) => q.flight.body.key === key && !q.flight.fall);
    return p ? { key: p.flight.body.key, x: p.x, y: p.y } : null;
  };
  function nearest(x: number, y: number, room: number): Spot | null {
    const [first] = places.filter((p) => !p.flight.fall)
      // What is pointed at already does not get lost at once.
      .map((p) => ({ p, far: Math.hypot(p.x - x, p.y - y) - (hot?.key === p.flight.body.key ? 8 : 0) })).sort((a, b) => a.far - b.far);
    const centre = Math.hypot(x - W / 2, y - H / 2) < R * 1.25;
    if (first && first.far < room && !(centre && first.p.depth < 0)) return spotOf(first.p.flight.body.key);
    return centre ? middle() : null;
  }

  function drawBody({ flight, x, y, r, near, fade }: Place, chosen: boolean, quiet: boolean, time: number): void {
    const { body, angle, fall } = flight;
    const light = fade * (quiet && !chosen ? 0.55 : 1);
    const more = chosen ? 1.3 : 1;
    const dark = body.kind === 'nebula' || (body.kind === 'beacon' && body.light === 'none');
    const red = body.kind === 'beacon' && body.light === 'failed';
    const tail = dark ? 0.16 : 0.42 * (0.35 + 0.65 * Math.min(1, speed));
    g.strokeStyle = red ? RED : dark ? DIM : GOLD;
    g.lineWidth = 1;
    for (let i = 0; i < 12; i += 1) {
      g.globalAlpha = (dark ? 0.14 : 0.34) * light * (1 - i / 12) ** 1.8;
      g.beginPath();
      g.ellipse(W / 2, H / 2, r, r * K, 0, angle - (tail * (i + 1.15)) / 12, angle - (tail * i) / 12);
      g.stroke();
    }
    g.globalAlpha = 1;
    if (body.kind !== 'beacon' && body.calls) beam(g, x, y, near, calm ? 0.85 : 0.62 + 0.38 * Math.sin(time * 1.7 + x * 0.002), light);
    if (body.kind === 'nebula') return cloud(g, x, y, 9 * near * more, time, 1.5 * light);
    if (body.kind === 'beacon') {
      if (dark) return ring(g, x, y, 4.56 * near * more, INK, (chosen ? 1 : 0.66) * light, 1.1);
      glow(g, x, y, 17.1 * near * (chosen ? 1.6 : 1), 0.28 * light);
      return disc(g, x, y, 4.94 * near * more, red ? RED : chosen ? WHITE : LIT, Math.min(1, 0.55 + 0.45 * light));
    }
    // Only proof gives light.
    glow(g, x, y, (12 + 8 * body.share) * near * (chosen ? 1.6 : 1), (body.share ? 0.1 + 0.34 * body.share : 0) * light);
    disc(g, x, y, (2.5 + 1.1 * body.share) * near * more, !body.share ? '#6d675b' : body.share === 1 ? WHITE : LIT, Math.min(1, 0.55 + 0.45 * light) * (fall ? light : 1));
    body.planets.forEach((planet, i, all) => {
      const at = angle * 5 + (i * TAU) / all.length;
      const [px, py] = [x + 13 * near * Math.cos(at), y + 13 * near * 0.55 * Math.sin(at)];
      if (planet === 'none') ring(g, px, py, 1.5 * near, INK, 0.75 * light, 0.9);
      else disc(g, px, py, 1.6 * near, planet === 'failed' ? RED : GOLD, 0.95 * light);
    });
  }
  function oval(r: number, color: string, alpha: number, width = 1): void {
    g.globalAlpha = alpha;
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    g.ellipse(W / 2, H / 2, r, r * K, 0, 0, 7);
    g.stroke();
    g.globalAlpha = 1;
  }
  /** The hole shines more with each star that fell in, and each of them is a spark in its disc. */
  function drawHole(): void {
    // What is behind it can not be seen. Below, the near side of its disc lies over it.
    g.fillStyle = '#050504';
    g.beginPath();
    g.arc(W / 2, H / 2, R, Math.PI, TAU);
    g.ellipse(W / 2, H / 2, R, Math.min(R, R * K * 1.5), 0, 0, Math.PI);
    g.fill();
    g.globalAlpha = hot?.key === MIDDLE ? 1 : 0.5 + 0.5 * (1 - Math.exp(-(inside ?? 0) / 7));
    g.drawImage(hole, W / 2 - parseFloat(hole.style.width) / 2, H / 2 - parseFloat(hole.style.height) / 2, parseFloat(hole.style.width), parseFloat(hole.style.height));
    g.globalAlpha = 1;
    for (let i = 0; i < Math.min(48, scene.inside); i += 1) {
      const r = R * (1.75 + 2.3 * chance('d', i));
      const at = chance('e', i) * TAU + turned * 0.5 * ((R * 1.75) / r) ** 1.5;
      const [x, y] = [r * Math.cos(at), r * K * Math.sin(at)];
      if (y > 0 || Math.hypot(x, y) > R) disc(g, W / 2 + x, H / 2 + y, small ? 0.6 : 0.85, '#fff3d0', 0.75);
    }
  }
  function draw(dt: number, time: number): void {
    measure();
    if (!W || !H) return;
    g.clearRect(0, 0, W, H);
    move(dt);
    const was = hot;
    hot = spotOf(focused ?? held) ?? (mouse && nearest(mouse.x, mouse.y, 22));
    if (hot?.key !== was?.key || (hot && was && Math.hypot(hot.x - was.x, hot.y - was.y) > 0.5)) point(hot);
    else hot = was;
    canvas.style.cursor = hot ? 'pointer' : '';

    const chosen = places.find((p) => !p.flight.fall && p.flight.body.key === (hot && hot.key !== MIDDLE ? hot.key : listed));
    g.save();
    g.translate(W / 2, H / 2);
    g.scale(1, K * 1.25);
    glow(g, 0, 0, A * 0.86, 0.07);
    g.restore();
    if (chosen) oval(chosen.r, GOLD, 0.42);
    for (const p of places) if (p.depth < 0) drawBody(p, p === chosen, hot !== null, time);
    drawHole();
    if (scene.pulses) for (let i = 0; i < 3; i += 1) {
      const way = (time * 0.09 + i / 3 + 0.1) % 1;
      oval(R * 1.7 + (A - R * 1.7) * way, '#ffe2a0', 0.3 * (1 - way) ** 1.4, 1.2);
    }
    if (wave < 1) oval(R * (1.4 + wave * 4), '#fff0c4', (1 - wave) * 0.5, 1.25);
    for (const p of places) if (p.depth >= 0) drawBody(p, p === chosen, hot !== null, time);
  }

  // --- time ---
  let frame = 0;
  let before = 0;
  let clock = 0;
  let seen = false;
  function tick(now: number): void {
    frame = 0;
    const dt = Math.min(0.05, (now - before) / 1000);
    before = now;
    if (!calm && !still) clock += dt;
    draw(dt, calm ? 0 : clock);
    if (moving) wake();
  }
  function wake(): void {
    if (!frame && seen && !document.hidden) frame = requestAnimationFrame(tick);
  }
  function sleep(): void {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  const look = new IntersectionObserver((all) => {
    seen = all.at(-1)!.isIntersecting;
    if (seen) wake();
    else sleep();
  });
  look.observe(canvas);
  const size = new ResizeObserver(wake);
  size.observe(canvas);

  const ear = new AbortController();
  const { signal } = ear;
  document.addEventListener('visibilitychange', () => (document.hidden ? sleep() : wake()), { signal });
  canvas.addEventListener('pointermove', (e) => {
    mouse = e.pointerType === 'touch' ? null : { x: e.offsetX, y: e.offsetY };
    wake();
  }, { signal });
  canvas.addEventListener('pointerleave', () => { mouse = null; wake(); }, { signal });
  document.addEventListener('pointerdown', (e) => {
    if (e.target === canvas || held === null) return;
    held = null;
    wake();
  }, { signal });
  canvas.addEventListener('click', (e) => {
    const finger = e instanceof PointerEvent && e.pointerType === 'touch';
    const hit = nearest(e.offsetX, e.offsetY, finger ? 30 : 22);
    const again = !finger || held === hit?.key;
    held = finger && !again && hit ? hit.key : null;
    wake();
    if (hit && again) open(hit.key);
  }, { signal });

  return {
    show(next) { scene = next; wake(); },
    light(key) { listed = key; wake(); },
    focus(key) { focused = key; wake(); },
    hold(time) { ({ still, calm } = time); wake(); },
    stop() {
      sleep();
      ear.abort();
      look.disconnect();
      size.disconnect();
    },
  };
}
