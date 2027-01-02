import * as THREE from "three";

export type SurfaceName = "planks" | "tiles" | "wallTiles" | "stucco" | "paint" | "carpet" | "concrete" | "grass" | "soil" | "roof" | "panels" | "cabinet" | "blind" | "curtain";
type Draw = (context: CanvasRenderingContext2D, size: number, random: () => number) => void;

const gray = (value: number, alpha = 1) => `rgba(${value},${value},${value},${alpha})`;
function speckle(context: CanvasRenderingContext2D, size: number, random: () => number, amount: number, dot: number, color: () => string) {
  for (let index = 0; index < amount; index += 1) {
    context.fillStyle = color();
    context.fillRect(random() * size, random() * size, dot * (0.5 + random()), dot * (0.5 + random()));
  }
}
function fill(context: CanvasRenderingContext2D, size: number, color: string) { context.fillStyle = color; context.fillRect(0, 0, size, size); }
function grid(context: CanvasRenderingContext2D, size: number, columns: number, rows: number, color: string, line: number) {
  context.fillStyle = color;
  for (let column = 0; column < columns; column += 1) context.fillRect((column * size) / columns, 0, line, size);
  for (let row = 0; row < rows; row += 1) context.fillRect(0, (row * size) / rows, size, line);
}

/** `meters`: ancho y alto real que cubre una repetición. Las texturas casi blancas se tiñen con el color del plano. */
const recipes: Record<SurfaceName, { meters: [number, number]; roughness: number; bump: number; draw: Draw }> = {
  planks: { meters: [1.8, 1.2], roughness: 0.5, bump: 0.6, draw(context, size, random) {
    const rows = 8, height = size / rows;
    for (let row = 0; row < rows; row += 1) {
      const offset = ((row * 0.37) % 1) * size;
      for (let column = -2; column < 2; column += 1) {
        const left = offset + (column * size) / 2, tone = 0.82 + ((row * 7 + ((column + 4) % 2) * 5) % 9) * 0.035;
        context.fillStyle = `rgb(${170 * tone},${151 * tone},${134 * tone})`;
        context.fillRect(left, row * height, size / 2, height);
        for (let grain = 0; grain < 26; grain += 1) {
          context.fillStyle = `rgba(${random() > 0.5 ? "66,50,40" : "205,188,170"},${0.06 + random() * 0.14})`;
          const start = random() * 0.7;
          context.fillRect(left + (start * size) / 2, (row + random()) * height, (random() * (1 - start) * size) / 2, 1 + random() * 3);
        }
        context.fillStyle = "#b5aa9d";
        context.fillRect(left, row * height, 3, height);
      }
      context.fillRect(0, row * height, size, 3);
    }
  } },
  tiles: { meters: [0.9, 0.9], roughness: 0.35, bump: 0.3, draw(context, size, random) {
    fill(context, size, "#cdb894");
    speckle(context, size, random, 2500, 14, () => `rgba(${random() > 0.5 ? "230,212,180" : "176,150,112"},.07)`);
    grid(context, size, 2, 2, "#ab9a7c", 4);
  } },
  wallTiles: { meters: [0.8, 0.6], roughness: 0.18, bump: 0.3, draw(context, size) { fill(context, size, "#f8f6f0"); grid(context, size, 2, 2, "#dcd7cb", 4); } },
  stucco: { meters: [1.2, 1.2], roughness: 1, bump: 2.5, draw(context, size, random) {
    fill(context, size, gray(232));
    speckle(context, size, random, 26000, 3, () => gray(random() > 0.5 ? 255 : 195, 0.3));
  } },
  paint: { meters: [2, 2], roughness: 0.85, bump: 0.2, draw(context, size, random) { fill(context, size, gray(250)); speckle(context, size, random, 7000, 3, () => gray(random() > 0.5 ? 255 : 244, 0.3)); } },
  carpet: { meters: [0.8, 0.8], roughness: 1, bump: 1.5, draw(context, size, random) { fill(context, size, "#a99f92"); speckle(context, size, random, 22000, 3, () => gray(random() * 255, 0.16)); } },
  concrete: { meters: [3, 3], roughness: 0.95, bump: 0.6, draw(context, size, random) {
    fill(context, size, "#aeaaa4");
    for (let index = 0; index < 70; index += 1) {
      const x = random() * size, y = random() * size, radius = 30 + random() * 90;
      for (const [dx, dy] of [[0, 0], [size, 0], [-size, 0], [0, size], [0, -size]]) {
        const blot = context.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, radius), tone = index % 2 ? 215 : 120;
        blot.addColorStop(0, gray(tone, 0.13)); blot.addColorStop(1, gray(tone, 0));
        context.fillStyle = blot; context.fillRect(0, 0, size, size);
      }
    }
    speckle(context, size, random, 14000, 2, () => gray(random() * 255, 0.12));
  } },
  grass: { meters: [1, 1], roughness: 1, bump: 3, draw(context, size, random) {
    fill(context, size, "#4a6a33");
    for (let index = 0; index < 16000; index += 1) {
      context.fillStyle = `hsla(${82 + random() * 28},${30 + random() * 18}%,${18 + random() * 24}%,.6)`;
      context.fillRect(random() * size, random() * size, 1.5, 4 + random() * 7);
    }
  } },
  soil: { meters: [2.5, 2.5], roughness: 1, bump: 3, draw(context, size, random) {
    fill(context, size, "#b39c83");
    speckle(context, size, random, 900, 34, () => `rgba(${random() > 0.5 ? "204,184,160" : "134,98,68"},.07)`);
    speckle(context, size, random, 15000, 4, () => `rgba(${random() > 0.5 ? "214,196,172" : "104,76,54"},.35)`);
  } },
  roof: { meters: [0.6, 1], roughness: 0.55, bump: 0, draw(context, size) {
    for (let x = 0; x < size; x += 1) { context.fillStyle = gray(178 + 70 * Math.sin((x / size) * Math.PI * 2 * 4)); context.fillRect(x, 0, 1, size); }
  } },
  panels: { meters: [2, 2], roughness: 1, bump: 1.2, draw(context, size, random) {
    fill(context, size, "#b3ada3");
    speckle(context, size, random, 500, 50, () => gray(random() > 0.5 ? 225 : 110, 0.05));
    speckle(context, size, random, 9000, 3, () => gray(random() * 255, 0.16));
    grid(context, size, 1, 4, "#77726a", 7);
    context.fillStyle = "#c3beb5"; context.fillRect(7, 0, size * 0.07, size);
  } },
  cabinet: { meters: [0.9, 0.9], roughness: 0.55, bump: 0, draw(context, size, random) {
    fill(context, size, "#d8c8ae");
    for (let index = 0; index < 420; index += 1) {
      context.fillStyle = `rgba(${random() > 0.5 ? "240,228,206" : "176,154,124"},${0.1 + random() * 0.22})`;
      context.fillRect(random() * size, 0, 1 + random() * 3, size);
    }
  } },
  blind: { meters: [1, 0.2], roughness: 1, bump: 0, draw(context, size) { fill(context, size, "#e9e1d3"); context.fillStyle = "#8a7b6c"; context.fillRect(0, 0, size, size * 0.5); } },
  curtain: { meters: [0.6, 0.6], roughness: 0.9, bump: 0, draw(context, size, random) {
    fill(context, size, "#f6f4f0");
    for (let index = 0; index < 24; index += 1) {
      context.save();
      context.translate(((index % 5) + 0.5) * (size / 5), (Math.floor(index / 5) + 0.5) * (size / 5));
      context.rotate(random() * 2 - 1);
      context.fillStyle = ["#7a3a6c", "#a8b23f", "#5f97a8", "#9a9488"][index % 4];
      context.beginPath(); context.ellipse(0, 0, size * 0.045, size * 0.08, 0, 0, Math.PI * 2); context.fill();
      context.restore();
    }
  } },
};

/** Texturas dibujadas en el navegador, para no descargar imágenes ni depender de terceros. */
export class Surfaces {
  private textures = new Map<SurfaceName, THREE.Texture>();
  constructor(private anisotropy: number) {}

  material(name: SurfaceName, color = "#ffffff") {
    const { roughness, bump } = recipes[name], map = this.texture(name);
    return new THREE.MeshStandardMaterial({ color, map, roughness, ...(bump ? { bumpMap: map, bumpScale: bump } : {}) });
  }

  dispose() { this.textures.forEach((texture) => texture.dispose()); this.textures.clear(); }

  private texture(name: SurfaceName) {
    const ready = this.textures.get(name);
    if (ready) return ready;
    const canvas = document.createElement("canvas"), size = 512, { draw, meters } = recipes[name];
    canvas.width = canvas.height = size;
    let seed = 7;
    const context = canvas.getContext("2d");
    // Azar con semilla fija: la casa se ve igual en cada visita.
    if (context) draw(context, size, () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; });
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(1 / meters[0], 1 / meters[1]);
    texture.anisotropy = this.anisotropy;
    this.textures.set(name, texture);
    return texture;
  }
}

/** Caja cuyas coordenadas de textura están en metros, para que el material no se estire. */
export function meterBox(width: number, height: number, depth: number): THREE.BoxGeometry {
  const geometry = new THREE.BoxGeometry(width, height, depth), uv = geometry.getAttribute("uv");
  const faces = [[depth, height], [depth, height], [width, depth], [width, depth], [width, height], [width, height]];
  for (let index = 0; index < uv.count; index += 1) {
    const [u, v] = faces[Math.floor(index / 4)];
    uv.setXY(index, uv.getX(index) * u, uv.getY(index) * v);
  }
  return geometry;
}

/**
 * Sombreado de interiores sin calcular rebotes de luz: oscurece los encuentros entre muros, piso y cielo,
 * y aclara cerca de las ventanas. Supone recintos rectangulares, que es como se guarda el plano.
 */
export function shadeRoom<T extends THREE.Material>(material: T, room: { min: THREE.Vector3; max: THREE.Vector3; windows: THREE.Vector3[] }): T {
  const windows = Array.from({ length: 3 }, (_, index) => room.windows[index] ?? new THREE.Vector3(0, -1000, 0));
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { roomMin: { value: room.min }, roomMax: { value: room.max }, roomWindows: { value: windows } });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vSpot; varying vec3 vFacing;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvSpot = (modelMatrix * vec4(transformed, 1.0)).xyz; vFacing = abs(mat3(modelMatrix) * objectNormal);");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vSpot; varying vec3 vFacing; uniform vec3 roomMin; uniform vec3 roomMax; uniform vec3 roomWindows[3];")
      .replace("#include <opaque_fragment>", `
        vec3 gap = max(min(vSpot - roomMin, roomMax - vSpot), 0.0);
        vec3 corner = mix(vec3(0.3, 0.34, 0.3) * exp(-gap * 4.5), vec3(0.0), step(0.5, vFacing));
        float glow = 0.0;
        for (int i = 0; i < 3; i++) { float away = distance(vSpot, roomWindows[i]); glow += 1.0 / (1.0 + away * away * 0.45); }
        outgoingLight *= (1.0 - corner.x) * (1.0 - corner.y) * (1.0 - corner.z) * (0.74 + 0.42 * min(glow, 1.0));
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => "recinto";
  return material;
}

/** Cielo despejado para el fondo del recorrido. */
export function skyTexture(): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 4; canvas.height = 256;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createLinearGradient(0, 0, 0, 256);
    for (const [stop, color] of [[0, "#2f79c9"], [0.38, "#7fb4e2"], [0.5, "#dcebf3"], [0.52, "#dfe6e2"], [1, "#d5ddd8"]] as const) gradient.addColorStop(stop, color);
    context.fillStyle = gradient; context.fillRect(0, 0, 4, 256);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.mapping = THREE.EquirectangularReflectionMapping;
  return texture;
}
