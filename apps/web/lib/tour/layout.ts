import type { Axis, Improvement, OpeningKind, RoomFinish, RoomKind, TourFloor, TourLayout, TourOpening, TourRoom } from "./types";

export const SLAB = 0.2;
export const PLAYER_RADIUS = 0.2;

/** Altura del nivel de piso terminado de cada planta. */
export function floorElevation(layout: TourLayout, index: number): number {
  return layout.floors.slice(0, index).reduce((sum, floor) => sum + floor.height + SLAB, 0);
}

export function roomAt(floor: TourFloor, x: number, z: number): TourRoom | undefined {
  const inside = floor.rooms.filter((room) => x >= room.x && x <= room.x + room.width && z >= room.z && z <= room.z + room.depth);
  return inside.find((room) => room.kind !== "outdoor") ?? inside[0];
}

export function indoorArea(layout: TourLayout): number {
  return layout.floors.flatMap((floor) => floor.rooms)
    .filter((room) => room.kind !== "outdoor")
    .reduce((sum, room) => sum + room.width * room.depth, 0);
}

export type WallSegment = {
  axis: Axis; at: number; from: number; to: number;
  kind: "wall" | "fence" | OpeningKind;
  /** Recintos a cada lado: antes y después de la línea del muro. */
  before?: TourRoom; after?: TourRoom;
};

const key = (value: number) => Math.round(value * 100);

/** Convierte los recintos en muros únicos, recortando puertas y ventanas. */
export function wallSegments(floor: TourFloor): WallSegment[] {
  type Edge = { from: number; to: number; side: "before" | "after"; room: TourRoom };
  const lines = new Map<string, { axis: Axis; at: number; edges: Edge[] }>();
  const add = (axis: Axis, at: number, edge: Edge) => {
    const id = `${axis}${key(at)}`;
    const line = lines.get(id) ?? { axis, at, edges: [] };
    line.edges.push(edge);
    lines.set(id, line);
  };
  for (const room of floor.rooms) {
    const right = room.x + room.width, front = room.z + room.depth;
    add("x", room.z, { from: room.x, to: right, side: "after", room });
    add("x", front, { from: room.x, to: right, side: "before", room });
    add("z", room.x, { from: room.z, to: front, side: "after", room });
    add("z", right, { from: room.z, to: front, side: "before", room });
  }

  const result: WallSegment[] = [];
  for (const line of lines.values()) {
    const openings = floor.openings.filter((item) => item.axis === line.axis && key(item.at) === key(line.at));
    const cuts = [...new Set([
      ...line.edges.flatMap((edge) => [key(edge.from), key(edge.to)]),
      ...openings.flatMap((item) => [key(item.center - item.width / 2), key(item.center + item.width / 2)]),
    ])].sort((a, b) => a - b);
    let last: WallSegment | undefined;
    for (let index = 0; index + 1 < cuts.length; index += 1) {
      const from = cuts[index] / 100, to = cuts[index + 1] / 100, middle = (from + to) / 2;
      const touching = line.edges.filter((edge) => middle > edge.from && middle < edge.to);
      if (!touching.length) { last = undefined; continue; }
      const side = (name: Edge["side"]) => {
        const rooms = touching.filter((edge) => edge.side === name).map((edge) => edge.room);
        return rooms.find((room) => room.kind !== "outdoor") ?? rooms[0];
      };
      const before = side("before"), after = side("after");
      // Dos zonas exteriores contiguas forman un solo patio, sin cierre entre ellas.
      if (before?.kind === "outdoor" && after?.kind === "outdoor") { last = undefined; continue; }
      const indoor = [before, after].some((room) => room && room.kind !== "outdoor");
      const opening = openings.find((item) => Math.abs(middle - item.center) < item.width / 2);
      const kind = opening ? (indoor || opening.kind !== "window" ? opening.kind : "fence") : indoor ? "wall" : "fence";
      if (last && last.kind === kind && last.before === before && last.after === after) last.to = to;
      else { last = { axis: line.axis, at: line.at, from, to, kind, before, after }; result.push(last); }
    }
  }
  return result;
}

/** Indica si una persona parada en (x, z) choca con un muro, ventana o cierre. */
export function collides(segments: WallSegment[], x: number, z: number): boolean {
  return segments.some((segment) => {
    if (segment.kind !== "wall" && segment.kind !== "fence" && segment.kind !== "window") return false;
    const along = segment.axis === "x" ? x : z, across = segment.axis === "x" ? z : x;
    const outside = Math.max(segment.from - along, 0, along - segment.to);
    return Math.hypot(outside, across - segment.at) < PLAYER_RADIUS;
  });
}

export type BudgetSummary = { estimated: number; committed: number; spent: number; count: number };

/** Las descartadas no suman. Comprometido: aprobadas más realizadas, con el costo real si existe. */
export function summarizeBudget(items: Improvement[]): BudgetSummary {
  const active = items.filter((item) => item.status !== "discarded");
  const cost = (item: Improvement) => item.actual_amount_minor ?? item.estimated_amount_minor;
  const sum = (list: Improvement[], amount: (item: Improvement) => number) => list.reduce((total, item) => total + amount(item), 0);
  return {
    count: active.length,
    estimated: sum(active, (item) => item.estimated_amount_minor),
    committed: sum(active.filter((item) => item.status === "approved" || item.status === "done"), cost),
    spent: sum(active.filter((item) => item.status === "done"), cost),
  };
}

const finishes: Record<RoomKind, RoomFinish> = {
  living: "ceramic", kitchen: "ceramic", bedroom: "carpet", bathroom: "ceramic", hall: "carpet",
  stairs: "wood", storage: "ceramic", outdoor: "grass", other: "ceramic",
};

export function newRoom(id: string, name: string, kind: RoomKind, x: number, z: number, width: number, depth: number): TourRoom {
  return { id, name, kind, x, z, width, depth, wall_color: "#f1ece1", finish: finishes[kind] };
}

/** Un recinto vacío, para armar cualquier propiedad desde cero. */
export function emptyLayout(): TourLayout {
  return {
    approximate: true, exterior_color: "#e4dccb", lot: null, photos: [],
    floors: [{ name: "Primer piso", height: 2.4, rooms: [newRoom("estar", "Estar", "living", 0, 0, 4, 4)], openings: [] }],
  };
}

/**
 * Modelo DOCA 63 según las láminas de arquitectura L1 y L2 (63,30 m²). Medidas a ejes de muro.
 * Origen: cruce de los ejes A y 3; x crece hacia el eje C y z hacia la calle.
 * La cocina y el dormitorio 3 se simplifican a un rectángulo.
 */
export function doca63Layout(): TourLayout {
  const opening = (id: string, kind: OpeningKind, axis: Axis, at: number, center: number, width: number): TourOpening =>
    ({ id, kind, axis, at, center, width });
  const indoor = (room: TourRoom, wall_color = "#f0e6c8"): TourRoom => ({ ...room, wall_color, finish: room.kind === "bathroom" ? "ceramic" : "wood" });
  const outdoor = (room: TourRoom, finish: RoomFinish): TourRoom => ({ ...room, finish });
  const white = "#f4f2ec";
  return {
    approximate: false, exterior_color: "#74786d", photos: [],
    // Lote tipo de la lámina: 8,55 x 15,90 m.
    lot: { points: [{ x: -2.6, z: -5.5 }, { x: 5.95, z: -5.5 }, { x: 5.95, z: 10.4 }, { x: -2.6, z: 10.4 }], gate: { x: -0.9, z: 10.4, width: 3 } },
    floors: [
      {
        name: "Primer piso", height: 2.31,
        rooms: [
          indoor(newRoom("estar-comedor", "Estar y comedor", "living", 1.3, 4.38, 3.88, 3.9)),
          indoor(newRoom("cocina", "Cocina", "kitchen", 0, 1.33, 1.92, 3.05), white),
          indoor(newRoom("dormitorio-1", "Dormitorio 1", "bedroom", 1.92, 0, 3.26, 2.72)),
          indoor(newRoom("bano-1", "Baño 1", "bathroom", 0, 0, 1.92, 1.33), white),
          indoor(newRoom("bano-visitas", "Baño de visitas", "bathroom", 3.1, 2.72, 2.08, 0.84), white),
          indoor(newRoom("pasillo", "Pasillo", "hall", 1.92, 2.72, 1.18, 1.66)),
          indoor(newRoom("escalera", "Escalera", "stairs", 3.1, 3.56, 2.08, 0.82)),
          outdoor(newRoom("patio", "Patio trasero", "outdoor", -2.6, -5.5, 8.55, 5.5), "grass"),
          outdoor(newRoom("pasillo-lateral", "Pasillo lateral", "outdoor", -2.6, 0, 2.6, 4.38), "concrete"),
          outdoor(newRoom("acceso-vehicular", "Acceso vehicular", "outdoor", -2.6, 4.38, 3.9, 6.02), "concrete"),
          outdoor(newRoom("antejardin", "Antejardín", "outdoor", 1.3, 8.28, 4.65, 2.12), "concrete"),
          outdoor(newRoom("franja-lateral", "Franja lateral", "outdoor", 5.18, 0, 0.77, 8.28), "concrete"),
        ],
        openings: [
          opening("puerta-principal", "door", "z", 1.3, 4.85, 0.8),
          opening("ventana-estar-lateral", "window", "z", 1.3, 6.44, 0.8),
          opening("ventana-estar-frente", "window", "x", 8.28, 3.24, 2.1),
          opening("estar-pasillo", "open", "x", 4.38, 2.51, 1.18),
          opening("pasillo-escalera", "open", "z", 3.1, 3.97, 0.82),
          opening("puerta-cocina", "door", "z", 1.92, 3.93, 0.75),
          opening("puerta-cocina-patio", "door", "z", 0, 3.66, 0.75),
          opening("ventana-cocina", "window", "z", 0, 2.77, 1),
          opening("ventana-cocina-frente", "window", "x", 4.38, 0.8, 0.5),
          opening("puerta-dormitorio-1", "door", "x", 2.72, 2.66, 0.75),
          opening("ventanal-dormitorio-1", "glass_door", "x", 0, 3.65, 1.8),
          opening("puerta-bano-1", "door", "z", 1.92, 0.43, 0.7),
          opening("ventana-bano-1", "window", "z", 0, 0.8, 0.5),
          opening("puerta-bano-visitas", "door", "z", 3.1, 3.2, 0.65),
          opening("ventana-bano-visitas", "window", "z", 5.18, 3.19, 0.5),
        ],
      },
      {
        name: "Segundo piso", height: 2.31,
        rooms: [
          indoor(newRoom("dormitorio-2", "Dormitorio 2", "bedroom", 0, 0, 3.31, 2.48)),
          indoor(newRoom("dormitorio-3", "Dormitorio 3", "bedroom", 3.31, 0, 1.87, 2.8)),
          indoor(newRoom("bano-2", "Baño 2", "bathroom", 0, 2.48, 1.27, 1.9), white),
          indoor(newRoom("estar-2", "Estar segundo piso", "hall", 1.27, 2.48, 2.04, 1.9)),
          indoor(newRoom("escalera-2", "Llegada de escalera", "stairs", 3.31, 2.8, 1.87, 1.58)),
        ],
        openings: [
          opening("puerta-dormitorio-2", "door", "x", 2.48, 2.42, 0.75),
          opening("puerta-dormitorio-3", "door", "x", 2.8, 3.72, 0.75),
          opening("puerta-bano-2", "door", "z", 1.27, 2.87, 0.7),
          opening("estar-escalera", "open", "z", 3.31, 3.59, 1.58),
          opening("ventana-dormitorio-2", "window", "x", 0, 1.5, 1.15),
          opening("ventana-dormitorio-3", "window", "x", 0, 3.92, 1.15),
          opening("ventana-bano-2", "window", "z", 0, 3.35, 0.5),
          opening("ventana-estar-2", "window", "x", 4.38, 1.81, 1),
          opening("ventana-escalera", "window", "z", 5.18, 3.2, 0.8),
        ],
      },
    ],
  };
}
