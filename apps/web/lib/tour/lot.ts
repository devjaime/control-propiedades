import type { Point, TourLayout, TourLot, TourRoom } from "./types";

export type LotSide = { from: Point; to: Point };

export function polygonArea(points: Point[]): number {
  return Math.abs(points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return sum + point.x * next.z - next.x * point.z;
  }, 0)) / 2;
}

export function lotSides(lot: TourLot): LotSide[] {
  return lot.points.map((from, index) => ({ from, to: lot.points[(index + 1) % lot.points.length] }));
}

export const sideLength = ({ from, to }: LotSide) => Math.hypot(to.x - from.x, to.z - from.z);

/** Posición (0 a 1) del punto del tramo más cercano, y su distancia. */
function project({ from, to }: LotSide, point: Point) {
  const dx = to.x - from.x, dz = to.z - from.z, square = dx * dx + dz * dz;
  const at = square ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.z - from.z) * dz) / square)) : 0;
  return { at, distance: Math.hypot(point.x - from.x - dx * at, point.z - from.z - dz * at) };
}

/** Cierre perimetral con el hueco del portón descontado. */
export function lotFences(lot: TourLot): LotSide[] {
  const sides = lotSides(lot), gate = lot.gate;
  if (!gate) return sides;
  const nearest = sides.reduce((best, side) => (project(side, gate).distance < project(best, gate).distance ? side : best));
  return sides.flatMap((side) => {
    if (side !== nearest) return [side];
    const { at } = project(side, gate), half = gate.width / 2 / sideLength(side);
    const point = (t: number) => ({ x: side.from.x + (side.to.x - side.from.x) * t, z: side.from.z + (side.to.z - side.from.z) * t });
    return [{ from: side.from, to: point(Math.max(0, at - half)) }, { from: point(Math.min(1, at + half)), to: side.to }]
      .filter((piece) => sideLength(piece) > 0.05);
  });
}

/** Tramo que ocupa el portón, sobre el deslinde más cercano. */
export function lotGate(lot: TourLot): LotSide | null {
  const gate = lot.gate;
  if (!gate) return null;
  const side = lotSides(lot).reduce((best, item) => (project(item, gate).distance < project(best, gate).distance ? item : best));
  const { at } = project(side, gate), half = gate.width / 2 / sideLength(side);
  const point = (t: number) => ({ x: side.from.x + (side.to.x - side.from.x) * t, z: side.from.z + (side.to.z - side.from.z) * t });
  return { from: point(Math.max(0, at - half)), to: point(Math.min(1, at + half)) };
}

/** Indica si dos tramos están sobre la misma línea, como la reja y su portón. */
export function aligned(one: LotSide, other: LotSide): boolean {
  const length = sideLength(other) || 1;
  const offset = (point: Point) => Math.abs((point.x - other.from.x) * (other.to.z - other.from.z) - (point.z - other.from.z) * (other.to.x - other.from.x)) / length;
  return offset(one.from) < 0.05 && offset(one.to) < 0.05;
}

export function touchesFence(fences: LotSide[], x: number, z: number, radius: number): boolean {
  return fences.some((side) => project(side, { x, z }).distance < radius);
}

/** Parte de una zona exterior que queda dentro del terreno. */
export function clipToLot(room: TourRoom, points: Point[]): Point[] {
  const limits: Array<{ axis: "x" | "z"; value: number; sign: 1 | -1 }> = [
    { axis: "x", value: room.x, sign: 1 }, { axis: "x", value: room.x + room.width, sign: -1 },
    { axis: "z", value: room.z, sign: 1 }, { axis: "z", value: room.z + room.depth, sign: -1 },
  ];
  return limits.reduce<Point[]>((shape, { axis, value, sign }) => shape.flatMap((point, index) => {
    const next = shape[(index + 1) % shape.length];
    const here = (point[axis] - value) * sign, there = (next[axis] - value) * sign;
    const kept = here >= 0 ? [point] : [];
    if (here >= 0 === there >= 0) return kept;
    const t = here / (here - there);
    return [...kept, { x: point.x + (next.x - point.x) * t, z: point.z + (next.z - point.z) * t }];
  }), points);
}

/** Rectángulo que envuelve el primer piso, como punto de partida para editar. */
export function rectangularLot(layout: TourLayout): TourLot {
  const rooms = layout.floors[0].rooms;
  const left = Math.min(...rooms.map((room) => room.x)), right = Math.max(...rooms.map((room) => room.x + room.width));
  const back = Math.min(...rooms.map((room) => room.z)), front = Math.max(...rooms.map((room) => room.z + room.depth));
  return { points: [{ x: left, z: back }, { x: right, z: back }, { x: right, z: front }, { x: left, z: front }], gate: { x: Math.min(left + 1.7, right), z: front, width: 3 } };
}
