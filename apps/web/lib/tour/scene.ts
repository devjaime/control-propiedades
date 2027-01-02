import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { collides, PLAYER_RADIUS, floorElevation, roomAt, SLAB, wallSegments, type WallSegment } from "./layout";
import { clipToLot, lotFences, touchesFence, type LotSide } from "./lot";
import { statusColors, type Improvement, type Point, type RoomFinish, type Spot, type TourLayout, type TourRoom } from "./types";

export type TourMode = "model" | "walk";
export type MoveKey = "forward" | "back" | "left" | "right";

type Callbacks = {
  onPickSpot: (spot: Spot) => void;
  onPickImprovement: (id: string) => void;
  onRoomChange: (room: TourRoom | undefined) => void;
};

const EYE = 1.55;
const WALL = 0.1;
const DOOR_TOP = 2.05;
const SILL = 0.95;
const FENCE = 1.8;
const finishColors: Record<RoomFinish, string> = {
  ceramic: "#cfc8ba", wood: "#9a8068", carpet: "#a99f92", concrete: "#b5b6b1", grass: "#8fae78", soil: "#b9a07d",
};
const moveKeys: Record<string, MoveKey> = {
  KeyW: "forward", ArrowUp: "forward", KeyS: "back", ArrowDown: "back",
  KeyA: "left", ArrowLeft: "left", KeyD: "right", ArrowRight: "right",
};

/** Escena del recorrido. No conoce React: recibe datos y avisa con callbacks. */
export class TourScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, 1, 0.05, 200);
  private orbit: OrbitControls;
  private house = new THREE.Group();
  private pins = new THREE.Group();
  private floors: Array<{ group: THREE.Group; ceiling: THREE.Group }> = [];
  private segments: WallSegment[][] = [];
  private fences: LotSide[] = [];
  private layout: TourLayout | null = null;
  private improvements: Improvement[] = [];
  private selected = "";
  private draft: Spot | null = null;
  private mode: TourMode = "model";
  private floor = 0;
  private yaw = 0;
  private pitch = 0;
  private held = new Set<MoveKey>();
  private target: THREE.Vector3 | null = null;
  private pointer: { x: number; y: number; moved: boolean } | null = null;
  private placing = false;
  private room: TourRoom | undefined;
  private dirty = true;
  private clock = performance.now();
  private observer: ResizeObserver;
  private listeners = new AbortController();

  constructor(private container: HTMLElement, private callbacks: Callbacks) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color("#dfe8e6");
    this.scene.add(new THREE.HemisphereLight("#ffffff", "#e9e3d8", 2.5));
    const sun = new THREE.DirectionalLight("#fff3dc", 1.6);
    sun.position.set(8, 14, 11);
    this.scene.add(sun, this.house, this.pins);
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.maxPolarAngle = Math.PI / 2.05;
    this.orbit.minDistance = 2;
    this.orbit.maxDistance = 45;
    this.orbit.addEventListener("change", () => { this.dirty = true; });
    this.listen();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  dispose() {
    this.listeners.abort();
    this.observer.disconnect();
    this.renderer.setAnimationLoop(null);
    this.orbit.dispose();
    this.clear(this.house);
    this.clear(this.pins);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  setLayout(layout: TourLayout) {
    const first = !this.layout;
    this.layout = layout;
    this.floor = Math.min(this.floor, layout.floors.length - 1);
    this.buildHouse(layout);
    this.buildPins();
    if (first) this.frameModel();
    this.updateVisibility();
  }

  setImprovements(items: Improvement[], selected: string, draft: Spot | null) {
    this.improvements = items;
    this.selected = selected;
    this.draft = draft;
    this.buildPins();
    this.updateVisibility();
  }

  setPlacing(placing: boolean) {
    this.placing = placing;
    this.renderer.domElement.style.cursor = placing ? "crosshair" : "grab";
  }

  setView(mode: TourMode, floor: number) {
    const modeChanged = mode !== this.mode, floorChanged = floor !== this.floor;
    this.mode = mode;
    this.floor = floor;
    this.orbit.enabled = mode === "model";
    this.held.clear();
    this.target = null;
    if (mode === "walk" && (modeChanged || floorChanged)) this.enterFloor(modeChanged);
    if (mode === "model" && modeChanged) this.frameModel();
    this.updateVisibility();
  }

  hold(key: MoveKey, active: boolean) {
    if (active) { this.held.add(key); this.target = null; } else this.held.delete(key);
  }

  /** Lleva la cámara a una mejora sin cambiar el modo actual. */
  focus(spot: Spot) {
    const point = this.world(spot);
    if (this.mode === "model") {
      this.orbit.target.copy(point);
      this.camera.position.copy(point).add(new THREE.Vector3(2.5, 5, 5));
      this.orbit.update();
    } else if (this.layout) {
      const room = this.layout.floors[spot.floor_index]?.rooms.find((item) => item.id === spot.room_id);
      if (room) this.camera.position.set(room.x + room.width / 2, this.eyeLevel(), room.z + room.depth / 2);
      const away = point.clone().sub(this.camera.position);
      if (Math.hypot(away.x, away.z) > 0.05) this.yaw = Math.atan2(-away.x, -away.z);
      this.pitch = THREE.MathUtils.clamp(Math.atan2(away.y, Math.hypot(away.x, away.z)), -1.2, 1.2);
      this.target = null;
      this.aim();
    }
    this.dirty = true;
  }

  goToRoom(room: TourRoom) {
    // Entra por un extremo y mira a lo largo del recinto, para verlo completo.
    const long = room.depth >= room.width;
    this.camera.position.set(room.x + room.width * (long ? 0.5 : 0.88), this.eyeLevel(), room.z + room.depth * (long ? 0.88 : 0.5));
    this.yaw = long ? 0 : Math.PI / 2;
    this.pitch = -0.15;
    this.target = null;
    this.aim();
  }

  private world(spot: Spot) {
    const base = this.layout ? floorElevation(this.layout, Math.min(spot.floor_index, this.layout.floors.length - 1)) : 0;
    return new THREE.Vector3(spot.x, base + spot.y, spot.z);
  }

  private eyeLevel() { return (this.layout ? floorElevation(this.layout, this.floor) : 0) + EYE; }

  private enterFloor(fromModel: boolean) {
    const floor = this.layout?.floors[this.floor];
    if (!floor) return;
    const start = (this.floor > 0 ? floor.rooms.find((room) => room.kind === "hall") : undefined)
      ?? (fromModel || this.floor > 0 ? undefined : floor.rooms.find((room) => room.kind === "stairs"))
      ?? floor.rooms.find((room) => room.kind === "living")
      ?? floor.rooms.find((room) => room.kind !== "outdoor") ?? floor.rooms[0];
    this.camera.position.set(start.x + start.width * (start.kind === "living" ? 0.4 : 0.5), this.eyeLevel(), start.z + start.depth * (start.kind === "living" ? 0.8 : 0.5));
    if (fromModel) { this.yaw = 0.15; this.pitch = -0.08; }
    this.aim();
  }

  private frameModel() {
    if (!this.layout) return;
    const rooms = this.layout.floors.flatMap((floor) => floor.rooms);
    const corners = this.layout.lot?.points ?? [];
    const xs = [...corners.map((point) => point.x), ...rooms.flatMap((room) => (corners.length && room.kind === "outdoor" ? [] : [room.x, room.x + room.width]))];
    const zs = [...corners.map((point) => point.z), ...rooms.flatMap((room) => (corners.length && room.kind === "outdoor" ? [] : [room.z, room.z + room.depth]))];
    const left = Math.min(...xs), right = Math.max(...xs), back = Math.min(...zs), front = Math.max(...zs);
    const size = Math.max(right - left, front - back, 4), portrait = Math.max(1, 1.15 / this.camera.aspect);
    this.orbit.target.set((left + right) / 2, 0.8, (back + front) / 2);
    this.camera.position.copy(this.orbit.target).add(new THREE.Vector3(0.5, 0.85, 0.65).multiplyScalar(size * 1.3 * portrait));
    this.orbit.update();
    this.dirty = true;
  }

  private aim() {
    this.camera.rotation.set(this.pitch, this.yaw, 0, "YXZ");
    this.dirty = true;
  }

  private listen() {
    const canvas = this.renderer.domElement, signal = this.listeners.signal;
    canvas.style.touchAction = "none";
    canvas.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary) { this.pointer = null; return; }
      this.pointer = { x: event.clientX, y: event.clientY, moved: false };
      canvas.setPointerCapture(event.pointerId);
    }, { signal });
    canvas.addEventListener("pointermove", (event) => {
      if (!this.pointer || !event.isPrimary) return;
      const dx = event.clientX - this.pointer.x, dy = event.clientY - this.pointer.y;
      if (!this.pointer.moved && Math.hypot(dx, dy) < 6) return;
      this.pointer = { x: event.clientX, y: event.clientY, moved: true };
      if (this.mode !== "walk") return;
      this.yaw += dx * 0.004;
      this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.004, -1.2, 1.2);
      this.aim();
    }, { signal });
    canvas.addEventListener("pointerup", (event) => {
      if (this.pointer && !this.pointer.moved) this.click(event);
      this.pointer = null;
    }, { signal });
    canvas.addEventListener("pointercancel", () => { this.pointer = null; }, { signal });
    window.addEventListener("keydown", (event) => {
      const key = moveKeys[event.code];
      const element = event.target as HTMLElement | null;
      if (!key || this.mode !== "walk" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (element?.closest("input, select, textarea, dialog")) return;
      event.preventDefault();
      this.hold(key, true);
    }, { signal });
    window.addEventListener("keyup", (event) => { const key = moveKeys[event.code]; if (key) this.hold(key, false); }, { signal });
    window.addEventListener("blur", () => this.held.clear(), { signal });
  }

  private click(event: PointerEvent) {
    const bounds = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(
      ((event.clientX - bounds.left) / bounds.width) * 2 - 1, -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
    ), this.camera);
    if (!this.placing) {
      const pin = ray.intersectObjects(this.pins.children.filter((item) => item.visible && item.userData.id), false)[0];
      if (pin) { this.callbacks.onPickImprovement(pin.object.userData.id as string); return; }
    }
    const surfaces = this.floors.filter((item) => item.group.visible)
      .flatMap((item) => (item.ceiling.visible ? [item.group, item.ceiling] : [item.group]));
    const hit = ray.intersectObjects(surfaces, true).find((item) => !item.object.userData.glass);
    if (!hit || !this.layout) return;
    if (this.placing) {
      const normal = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
      const point = hit.point.clone().addScaledVector(normal, 0.06);
      let index = 0;
      while (index + 1 < this.layout.floors.length && point.y >= floorElevation(this.layout, index + 1) - SLAB / 2) index += 1;
      const round = (value: number) => Math.round(value * 1000) / 1000;
      this.callbacks.onPickSpot({
        floor_index: index, room_id: roomAt(this.layout.floors[index], point.x, point.z)?.id ?? "",
        x: round(point.x), y: round(point.y - floorElevation(this.layout, index)), z: round(point.z),
      });
    } else if (this.mode === "walk" && hit.object.userData.ground && !this.blocked(hit.point.x, hit.point.z)) {
      this.target = new THREE.Vector3(hit.point.x, this.eyeLevel(), hit.point.z);
    }
  }

  private tick() {
    const now = performance.now(), delta = Math.min((now - this.clock) / 1000, 0.1);
    this.clock = now;
    if (this.mode === "walk") this.walk(delta);
    if (!this.dirty) return;
    this.dirty = false;
    this.renderer.render(this.scene, this.camera);
  }

  private blocked(x: number, z: number) {
    return collides(this.segments[this.floor] ?? [], x, z) || (this.floor === 0 && touchesFence(this.fences, x, z, PLAYER_RADIUS));
  }

  private walk(delta: number) {
    const position = this.camera.position;
    if (this.held.size) {
      const ahead = Number(this.held.has("forward")) - Number(this.held.has("back"));
      const aside = Number(this.held.has("right")) - Number(this.held.has("left"));
      const length = Math.hypot(ahead, aside);
      if (length) {
        const step = (2.2 * delta) / length;
        const dx = (-Math.sin(this.yaw) * ahead + Math.cos(this.yaw) * aside) * step;
        const dz = (-Math.cos(this.yaw) * ahead - Math.sin(this.yaw) * aside) * step;
        // Si ya está dentro de un muro (por un cambio de medidas) se le permite salir.
        const stuck = this.blocked(position.x, position.z);
        if (stuck || !this.blocked(position.x + dx, position.z)) position.x += dx;
        if (stuck || !this.blocked(position.x, position.z + dz)) position.z += dz;
        this.dirty = true;
      }
    } else if (this.target) {
      position.lerp(this.target, 1 - Math.exp(-5 * delta));
      if (position.distanceTo(this.target) < 0.02) this.target = null;
      this.dirty = true;
    }
    const floor = this.layout?.floors[this.floor];
    this.reportRoom(floor && roomAt(floor, position.x, position.z));
  }

  private reportRoom(room: TourRoom | undefined) {
    if (room?.id === this.room?.id) return;
    this.room = room;
    this.callbacks.onRoomChange(room);
  }

  private resize() {
    const { clientWidth: width, clientHeight: height } = this.container;
    if (!width || !height) return;
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private updateVisibility() {
    const walking = this.mode === "walk";
    this.camera.fov = walking ? 72 : 45;
    this.camera.updateProjectionMatrix();
    this.floors.forEach(({ group, ceiling }, index) => {
      group.visible = walking || index <= this.floor;
      ceiling.visible = walking;
    });
    for (const pin of this.pins.children) pin.visible = walking ? pin.userData.floor === this.floor : pin.userData.floor <= this.floor;
    if (!walking) this.reportRoom(undefined);
    this.dirty = true;
  }

  private clear(group: THREE.Group) {
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh) && !(object instanceof THREE.Sprite)) return;
      if (object instanceof THREE.Mesh) object.geometry.dispose();
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if ("map" in material && material.map instanceof THREE.Texture) material.map.dispose();
        material.dispose();
      }
    });
    group.clear();
  }

  private buildPins() {
    this.clear(this.pins);
    const add = (spot: Spot, label: string, color: string, large: boolean, id = "") => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 96;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.beginPath();
      context.arc(48, 48, 40, 0, Math.PI * 2);
      context.fillStyle = color;
      context.fill();
      context.lineWidth = large ? 12 : 6;
      context.strokeStyle = large ? "#ffd66b" : "#ffffff";
      context.stroke();
      context.fillStyle = "#ffffff";
      context.font = "700 42px system-ui, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(label, 48, 51);
      const map = new THREE.CanvasTexture(canvas);
      map.colorSpace = THREE.SRGBColorSpace;
      const pin = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false, sizeAttenuation: false }));
      pin.scale.setScalar(large ? 0.06 : 0.045);
      pin.position.copy(this.world(spot));
      pin.renderOrder = large ? 11 : 10;
      pin.userData = { id, floor: spot.floor_index };
      this.pins.add(pin);
    };
    this.improvements.forEach((item, index) => {
      if (item.status === "discarded" && item.id !== this.selected) return;
      add(item, String(index + 1), statusColors[item.status], item.id === this.selected, item.id);
    });
    if (this.draft) add(this.draft, "+", "#17231d", true);
  }

  private buildHouse(layout: TourLayout) {
    this.clear(this.house);
    this.floors = [];
    this.fences = layout.lot ? lotFences(layout.lot) : [];
    // Con deslindes propios, el cierre sigue el terreno y no el borde de cada zona exterior.
    this.segments = layout.floors.map((floor) => wallSegments(floor).filter((segment) => !layout.lot || segment.kind !== "fence"));
    layout.floors.forEach((floor, index) => {
      const group = new THREE.Group(), ceiling = new THREE.Group();
      group.position.y = ceiling.position.y = floorElevation(layout, index);
      const box = (parent: THREE.Object3D, size: [number, number, number], at: [number, number, number], color: string, data = {}) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshStandardMaterial({ color, roughness: 0.9 }));
        mesh.position.set(...at);
        mesh.userData = data;
        parent.add(mesh);
        return mesh;
      };
      for (const room of floor.rooms) {
        const outdoor = room.kind === "outdoor";
        const middle: [number, number] = [room.x + room.width / 2, room.z + room.depth / 2];
        if (outdoor && layout.lot) { this.buildGround(group, clipToLot(room, layout.lot.points), finishColors[room.finish], -0.02); continue; }
        const thickness = outdoor ? 0.1 : SLAB;
        // El exterior queda 2 cm más abajo para no pelear con el piso interior.
        box(group, [room.width, thickness, room.depth], [middle[0], -thickness / 2 - (outdoor ? 0.02 : 0), middle[1]], finishColors[room.finish], { ground: true });
        if (!outdoor) {
          box(ceiling, [room.width, 0.04, room.depth], [middle[0], floor.height - 0.02, middle[1]], "#f7f5ef");
          if (room.kind !== "stairs" || index + 1 < layout.floors.length) this.furnish(room, (size, at, color) => box(group, size, [room.x + at[0], at[1], room.z + at[2]], color));
        }
      }
      for (const segment of this.segments[index]) this.buildWall(group, segment, floor.height);
      if (index === 0 && layout.lot) {
        this.buildGround(group, layout.lot.points, "#b9ab90", -0.04);
        for (const side of this.fences) {
          const length = Math.hypot(side.to.x - side.from.x, side.to.z - side.from.z);
          const fence = box(group, [length + 0.05, FENCE, 0.05], [(side.from.x + side.to.x) / 2, FENCE / 2 - 0.04, (side.from.z + side.to.z) / 2], "#a89579");
          fence.rotation.y = -Math.atan2(side.to.z - side.from.z, side.to.x - side.from.x);
        }
      }
      this.house.add(group, ceiling);
      this.floors.push({ group, ceiling });
    });
  }

  private buildGround(group: THREE.Group, points: Point[], color: string, height: number) {
    if (points.length < 3) return;
    // La forma se dibuja en (x, -z) para que al acostarla quede mirando hacia arriba.
    const shape = new THREE.Shape(points.map((point) => new THREE.Vector2(point.x, -point.z)));
    const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshStandardMaterial({ color, roughness: 1 }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = height;
    mesh.userData.ground = true;
    group.add(mesh);
  }

  private buildWall(group: THREE.Group, segment: WallSegment, height: number) {
    const fence = segment.kind === "fence";
    const length = segment.to - segment.from, middle = (segment.from + segment.to) / 2;
    const indoor = [segment.before, segment.after].some((room) => room && room.kind !== "outdoor");
    const color = (room: TourRoom | undefined) => (fence ? "#a89579" : room && room.kind !== "outdoor" ? room.wall_color : this.layout?.exterior_color ?? "#e4dccb");
    const along = segment.axis === "x";
    const piece = (bottom: number, top: number) => {
      if (top - bottom < 0.01) return;
      const depth = fence ? 0.05 : WALL, full = length + (segment.kind === "wall" ? WALL : 0);
      const edge = "#d8d0c0";
      // Caras de BoxGeometry: +x, -x, +y, -y, +z, -z.
      const faces = along
        ? [edge, edge, edge, edge, color(segment.after), color(segment.before)]
        : [color(segment.after), color(segment.before), edge, edge, edge, edge];
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(along ? full : depth, top - bottom, along ? depth : full),
        faces.map((value) => new THREE.MeshStandardMaterial({ color: value, roughness: 0.95 })),
      );
      mesh.position.set(along ? middle : segment.at, (bottom + top) / 2, along ? segment.at : middle);
      group.add(mesh);
    };
    if (fence) piece(0, FENCE);
    else if (segment.kind === "wall") piece(0, height);
    else if (indoor && segment.kind !== "open") {
      piece(Math.min(DOOR_TOP, height), height);
      if (segment.kind === "window" || segment.kind === "glass_door") {
        const sill = segment.kind === "window" ? SILL : 0;
        piece(0, sill);
        const glass = new THREE.Mesh(
          new THREE.BoxGeometry(along ? length : 0.02, DOOR_TOP - sill, along ? 0.02 : length),
          new THREE.MeshStandardMaterial({ color: "#9cc7d6", transparent: true, opacity: 0.35, roughness: 0.1 }),
        );
        glass.position.set(along ? middle : segment.at, (DOOR_TOP + sill) / 2, along ? segment.at : middle);
        glass.userData.glass = true;
        group.add(glass);
      }
    }
  }

  /** Muebles esquemáticos para reconocer cada recinto; no representan los reales. */
  private furnish(room: TourRoom, box: (size: [number, number, number], at: [number, number, number], color: string) => void) {
    const { width: w, depth: d } = room;
    if (room.kind === "bedroom" && w > 1.8 && d > 2) {
      const bed = Math.min(1.4, w - 0.9);
      box([bed, 0.45, 1.9], [0.15 + bed / 2, 0.225, d / 2], "#8ea3a8");
      box([bed - 0.2, 0.1, 0.35], [0.15 + bed / 2, 0.5, d / 2 - 0.7], "#f4f1ea");
    } else if (room.kind === "living" && w > 2.5 && d > 2.5) {
      box([0.8, 0.42, 1.7], [0.5, 0.21, d * 0.66], "#6d8577");
      box([0.2, 0.8, 1.7], [0.2, 0.4, d * 0.66], "#5f7568");
      box([0.5, 0.35, 0.8], [1.45, 0.175, d * 0.66], "#a07d54");
    } else if (room.kind === "kitchen" && w > 1.3 && d > 1.8) {
      box([0.55, 0.88, d * 0.6], [0.33, 0.44, d * 0.4], "#d9d4c8");
      box([0.58, 0.04, d * 0.6], [0.33, 0.9, d * 0.4], "#4d5350");
    } else if (room.kind === "bathroom" && w > 1 && d > 1) {
      box([0.38, 0.42, 0.55], [w - 0.35, 0.21, 0.4], "#fbfbf8");
      box([0.38, 0.35, 0.18], [w - 0.35, 0.58, 0.18], "#fbfbf8");
      box([0.5, 0.82, 0.4], [w - 0.95, 0.41, 0.28], "#eceae2");
    } else if (room.kind === "stairs") {
      // Tramo esquemático que sube a lo largo del lado mayor del recinto.
      const steps = 8, sideways = w > d, tread = (Math.max(w, d) - 0.6) / steps;
      const run = Math.min(0.8, Math.min(w, d) - 0.12);
      for (let step = 0; step < steps; step += 1) {
        const rise = (step + 1) * 0.19, advance = 0.55 + tread * (step + 0.5);
        if (sideways) box([tread, rise, run], [advance, rise / 2, d / 2], "#b28757");
        else box([run, rise, tread], [w - run / 2 - 0.06, rise / 2, d - advance], "#b28757");
      }
    }
  }
}
