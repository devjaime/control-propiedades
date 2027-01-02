import type { Point, TourFloor, TourRoom } from "./types";

export type FittingMaterial = "white" | "cabinet" | "counter" | "steel" | "dark" | "curtain" | "mirror" | "wood" | "bulb";
/** Caja o elipsoide, centrado en `at`, en metros del plano. */
export type Fitting = { size: [number, number, number]; at: [number, number, number]; material: FittingMaterial; round?: boolean };

/** Artefactos fijos de cada recinto. Su posición es una estimación a partir de las puertas. */
export function fittings(room: TourRoom, floor: TourFloor, continues: boolean): Fitting[] {
  const list: Fitting[] = [], { x, z, width: w, depth: d } = room;
  const doors = floor.openings.filter((item) => item.kind !== "window").map((item): Point => (item.axis === "x" ? { x: item.center, z: item.at } : { x: item.at, z: item.center }))
    .filter((point) => point.x > x - 0.05 && point.x < x + w + 0.05 && point.z > z - 0.05 && point.z < z + d + 0.05);
  const long = d >= w ? "z" : "x", length = Math.max(w, d), breadth = Math.min(w, d);
  // `a` recorre el lado largo desde el extremo de la puerta; `b` cruza desde el muro más lejano a ella.
  const door = doors[0] ?? { x, z }, alongDoor = long === "z" ? door.z - z : door.x - x, acrossDoor = long === "z" ? door.x - x : door.z - z;
  const flipA = alongDoor > length / 2, flipB = acrossDoor < breadth / 2;
  // `size` va a lo largo, a lo ancho y en altura.
  const put = (material: FittingMaterial, a: number, b: number, y: number, size: [number, number, number], round = false) => {
    const along = flipA ? length - a : a, across = flipB ? breadth - b : b;
    list.push({ material, round, at: long === "z" ? [x + across, y, z + along] : [x + along, y, z + across], size: long === "z" ? [size[1], size[2], size[0]] : [size[0], size[2], size[1]] });
  };

  if (room.kind === "kitchen" && breadth > 1.3 && length > 1.8) {
    // Dos muebles base al fondo, con lavaplatos, encimera, horno, campana y mueble alto.
    const run = Math.min(length * 0.62, 2.6), from = length - run / 2;
    const side = (near: boolean) => (near ? 0.3 : breadth - 0.3), front = (near: boolean) => (near ? 0.605 : breadth - 0.605);
    for (const near of breadth > 1.75 ? [true, false] : [true]) {
      put("dark", from, side(near), 0.05, [run, 0.5, 0.1]);
      put("cabinet", from, side(near), 0.48, [run, 0.58, 0.76]);
      put("counter", from, side(near), 0.88, [run + 0.02, 0.63, 0.04]);
      for (let part = 1; part < 4; part += 1) put("dark", length - (run * part) / 4, front(near) - (near ? 0.012 : -0.012), 0.48, [0.006, 0.01, 0.74]);
    }
    // El lado del lavaplatos es el que tiene ventana, si la hay.
    const window = floor.openings.find((item) => item.kind === "window" && item.axis === long && (Math.abs(item.at - (long === "z" ? x : z)) < 0.05 || Math.abs(item.at - (long === "z" ? x + w : z + d)) < 0.05)
      && item.center > (long === "z" ? z : x) && item.center < (long === "z" ? z + d : x + w));
    const low = window ? Math.abs(window.at - (long === "z" ? x : z)) < 0.05 : true, near = low !== flipB;
    const sink = window ? Math.abs((flipA ? length : 0) - (window.center - (long === "z" ? z : x))) : from, hob = length - 0.38;
    const inset = near ? 0.32 : breadth - 0.32, wall = near ? 0.17 : breadth - 0.17;
    put("steel", sink, inset, 0.905, [0.78, 0.44, 0.012]);
    put("dark", sink + 0.17, inset, 0.9, [0.34, 0.32, 0.026]);
    put("steel", sink + 0.17, near ? 0.1 : breadth - 0.1, 1.02, [0.025, 0.025, 0.24]);
    put("steel", sink + 0.17, near ? 0.19 : breadth - 0.19, 1.14, [0.022, 0.2, 0.022]);
    put("dark", hob, inset, 0.908, [0.56, 0.48, 0.016]);
    for (const [da, db] of [[-0.14, -0.11], [0.14, -0.11], [-0.14, 0.11], [0.14, 0.11]]) put("steel", hob + da, inset + db, 0.922, [0.13, 0.13, 0.014], true);
    put("dark", hob, near ? 0.598 : breadth - 0.598, 0.5, [0.56, 0.02, 0.56]);
    put("steel", hob, near ? 0.62 : breadth - 0.62, 0.71, [0.44, 0.02, 0.02]);
    put("cabinet", hob - 0.02, wall, 1.78, [0.7, 0.32, 0.6]);
    put("steel", hob - 0.02, near ? 0.22 : breadth - 0.22, 1.46, [0.62, 0.44, 0.045]);
  } else if (room.kind === "bathroom" && breadth > 0.7 && length > 1.2) {
    const tub = breadth > 1.1;
    if (tub) {
      put("white", length - 0.35, breadth / 2, 0.25, [0.66, breadth - 0.1, 0.5]);
      put("mirror", length - 0.35, breadth / 2, 0.497, [0.5, breadth - 0.34, 0.012], true);
      for (let fold = 0; fold < 5; fold += 1) put("curtain", length - 0.74 + (fold % 2) * 0.035, 0.1 + fold * 0.07, 1.2, [0.03, 0.075, 1.55]);
      put("steel", length - 0.72, breadth / 2, 1.99, [0.022, breadth - 0.08, 0.022]);
    }
    const end = length - (tub ? 0.7 : 0);
    const toilet = end - 0.28;
    put("white", toilet, 0.3, 0.2, [0.26, 0.44, 0.4], true);
    put("white", toilet, 0.36, 0.4, [0.37, 0.48, 0.06], true);
    put("white", toilet, 0.13, 0.56, [0.38, 0.17, 0.34]);
    const basin = Math.max(0.28, toilet - 0.5);
    put("white", basin, 0.16, 0.36, [0.15, 0.15, 0.72], true);
    put("white", basin, 0.24, 0.78, [0.5, 0.4, 0.15], true);
    put("steel", basin, 0.1, 0.89, [0.035, 0.1, 0.07]);
    put("mirror", basin, 0.058, 1.45, [0.5, 0.008, 0.7]);
  } else if (room.kind === "stairs" && continues) {
    // Tramo esquemático que sube a lo largo del lado mayor del recinto.
    const steps = 8, sideways = w > d, tread = (length - 0.6) / steps, run = Math.min(0.8, breadth - 0.12);
    for (let step = 0; step < steps; step += 1) {
      const rise = (step + 1) * 0.19, advance = 0.55 + tread * (step + 0.5);
      list.push({ material: "wood", size: sideways ? [tread, rise, run] : [run, rise, tread], at: sideways ? [x + advance, rise / 2, z + d / 2] : [x + w - run / 2 - 0.06, rise / 2, z + d - advance] });
    }
  }
  if (room.kind !== "outdoor" && room.kind !== "stairs") {
    list.push({ material: "white", round: true, size: [0.11, 0.08, 0.11], at: [x + w / 2, floor.height - 0.07, z + d / 2] });
    list.push({ material: "bulb", round: true, size: [0.065, 0.1, 0.065], at: [x + w / 2, floor.height - 0.15, z + d / 2] });
  }
  return list;
}
