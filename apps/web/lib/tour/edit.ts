import type { Axis, TourFloor, TourLayout, TourOpening, TourRoom } from "./types";

export type Side = "back" | "front" | "left" | "right";
export const sideLabels: Record<Side, string> = { back: "Muro del fondo", front: "Muro del frente", left: "Muro izquierdo", right: "Muro derecho" };
const same = (a: number, b: number) => Math.abs(a - b) < 0.006;
const round = (value: number) => Math.round(value * 100) / 100;

export function sideLine(room: TourRoom, side: Side): { axis: Axis; at: number; from: number; to: number } {
  const right = round(room.x + room.width), front = round(room.z + room.depth);
  if (side === "back" || side === "front") return { axis: "x", at: side === "back" ? room.z : front, from: room.x, to: right };
  return { axis: "z", at: side === "left" ? room.x : right, from: room.z, to: front };
}

/** Desplaza un muro completo del piso: los recintos vecinos y sus puertas lo siguen. Devuelve null si alguno queda sin espacio. */
export function moveWall(floor: TourFloor, axis: Axis, at: number, next: number): TourFloor | null {
  const [start, size] = axis === "x" ? (["z", "depth"] as const) : (["x", "width"] as const);
  const rooms = floor.rooms.map((room) => {
    const near = same(room[start], at) ? next : room[start];
    const far = same(room[start] + room[size], at) ? next : room[start] + room[size];
    return { ...room, [start]: round(near), [size]: round(far - near) };
  });
  if (rooms.some((room) => room.width < 0.3 || room.depth < 0.3)) return null;
  return { ...floor, rooms, openings: floor.openings.map((item) => (item.axis === axis && same(item.at, at) ? { ...item, at: round(next) } : item)) };
}

export function roomOpenings(floor: TourFloor, room: TourRoom): Array<{ opening: TourOpening; side: Side }> {
  return floor.openings.flatMap((opening) => {
    const side = (Object.keys(sideLabels) as Side[]).find((name) => {
      const line = sideLine(room, name);
      return line.axis === opening.axis && same(line.at, opening.at) && opening.center > line.from && opening.center < line.to;
    });
    return side ? [{ opening, side }] : [];
  });
}

export function replaceFloor(layout: TourLayout, index: number, floor: TourFloor): TourLayout {
  return { ...layout, floors: layout.floors.map((item, position) => (position === index ? floor : item)) };
}
