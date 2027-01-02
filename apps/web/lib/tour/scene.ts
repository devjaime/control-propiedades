import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { collides, PLAYER_RADIUS, floorElevation, roomAt, SLAB, wallSegments, type WallSegment } from "./layout";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { fittings, type FittingMaterial } from "./fittings";
import { aligned, clipToLot, lotFences, lotGate, touchesFence, type LotSide } from "./lot";
import { meterBox, shadeRoom, skyTexture, Surfaces, type SurfaceName } from "./surfaces";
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
const FENCE = 2;
const OVERHANG = 0.35;
const PITCH = 0.45;
const finishSurfaces: Record<RoomFinish, SurfaceName> = {
  ceramic: "tiles", wood: "planks", carpet: "carpet", concrete: "concrete", grass: "grass", soil: "soil",
};
const plain: Record<Exclude<FittingMaterial, "cabinet" | "wood" | "curtain">, THREE.MeshStandardMaterialParameters> = {
  white: { color: "#f6f5f1", roughness: 0.25 }, counter: { color: "#2b2624", roughness: 0.4 }, steel: { color: "#c5c8c9", roughness: 0.25, metalness: 0.85 },
  dark: { color: "#1d1e20", roughness: 0.35 }, mirror: { color: "#dfe7e8", roughness: 0.04, metalness: 0.95 },
  bulb: { color: "#fffaf0", emissive: "#fff1d0", emissiveIntensity: 0.7 },
};
type Region = { left: number; right: number; back: number; front: number };
const bounds = (rooms: TourRoom[]): Region => ({
  left: Math.min(...rooms.map((room) => room.x)), right: Math.max(...rooms.map((room) => room.x + room.width)),
  back: Math.min(...rooms.map((room) => room.z)), front: Math.max(...rooms.map((room) => room.z + room.depth)),
});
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
  private sun = new THREE.DirectionalLight("#fff0d6", 3.2);
  private house = new THREE.Group();
  private pins = new THREE.Group();
  private roofs = new THREE.Group();
  private surroundings: THREE.Mesh;
  private surfaces: Surfaces;
  private sky = skyTexture();
  private environment: THREE.WebGLRenderTarget;
  private roof = false;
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
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // La casa no se mueve: las sombras se recalculan solo cuando cambia lo visible.
    this.renderer.shadowMap.autoUpdate = false;
    this.surfaces = new Surfaces(Math.min(8, this.renderer.capabilities.getMaxAnisotropy()));
    const generator = new THREE.PMREMGenerator(this.renderer);
    this.environment = generator.fromScene(new RoomEnvironment(), 0.04);
    generator.dispose();
    this.scene.background = this.sky;
    this.scene.environment = this.environment.texture;
    this.scene.environmentIntensity = 0.55;
    this.scene.add(new THREE.HemisphereLight("#f6f9ff", "#fbf3e6", 1.35));
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.surroundings = new THREE.Mesh(new THREE.CircleGeometry(70, 48), this.surfaces.material("concrete", "#cfc6b8"));
    this.surroundings.rotation.x = -Math.PI / 2;
    this.surroundings.position.y = -0.08;
    this.surroundings.receiveShadow = true;
    const uv = this.surroundings.geometry.getAttribute("uv");
    for (let index = 0; index < uv.count; index += 1) uv.setXY(index, uv.getX(index) * 140, uv.getY(index) * 140);
    this.scene.add(this.sun, this.sun.target, this.house, this.pins, this.surroundings);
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
    this.surroundings.geometry.dispose();
    (this.surroundings.material as THREE.Material).dispose();
    this.surfaces.dispose();
    this.sky.dispose();
    this.environment.dispose();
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

  /** En la maqueta, el techo tapa los recintos; al recorrer siempre está puesto. */
  setRoof(visible: boolean) {
    this.roof = visible;
    this.updateVisibility();
  }

  /** Ubica a la persona en un punto, mirando en una dirección (en radianes). */
  lookFrom(x: number, z: number, yaw: number, pitch: number) {
    this.camera.position.set(x, this.eyeLevel(), z);
    this.yaw = yaw;
    this.pitch = pitch;
    this.target = null;
    this.aim();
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
    const whole = walking || (this.roof && this.floor === this.floors.length - 1);
    this.roofs.visible = whole;
    this.surroundings.visible = walking;
    this.renderer.shadowMap.needsUpdate = true;
    this.floors.forEach(({ group, ceiling }, index) => {
      group.visible = walking || index <= this.floor;
      ceiling.visible = whole;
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
        if (object instanceof THREE.Sprite) object.material.map?.dispose();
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

  private mesh(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], at: [number, number, number], data = {}) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(...at);
    mesh.userData = data;
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  private painted(color: string, roughness = 0.45) { return new THREE.MeshStandardMaterial({ color, roughness }); }

  private buildHouse(layout: TourLayout) {
    this.clear(this.house);
    this.floors = [];
    this.roofs = new THREE.Group();
    const gate = layout.lot && lotGate(layout.lot);
    const fences = layout.lot ? lotFences(layout.lot) : [];
    this.fences = gate ? [...fences, gate] : fences;
    // Con deslindes propios, el cierre sigue el terreno y no el borde de cada zona exterior.
    this.segments = layout.floors.map((floor) => wallSegments(floor).filter((segment) => !layout.lot || segment.kind !== "fence"));
    layout.floors.forEach((floor, index) => {
      const group = new THREE.Group(), ceiling = new THREE.Group(), base = floorElevation(layout, index);
      const windows = this.segments[index].filter((segment) => segment.kind === "window" || segment.kind === "glass_door");
      const shade = (room: TourRoom, material: THREE.Material) => shadeRoom(material, {
        min: new THREE.Vector3(room.x, base, room.z), max: new THREE.Vector3(room.x + room.width, base + floor.height, room.z + room.depth),
        windows: windows.filter((segment) => segment.before === room || segment.after === room).map((segment) => {
          const middle = (segment.from + segment.to) / 2;
          return segment.axis === "x" ? new THREE.Vector3(middle, base + 1.4, segment.at) : new THREE.Vector3(segment.at, base + 1.4, middle);
        }),
      });
      group.position.y = ceiling.position.y = floorElevation(layout, index);
      floor.rooms.forEach((room, order) => {
        const outdoor = room.kind === "outdoor", finish = finishSurfaces[room.finish];
        const middle: [number, number] = [room.x + room.width / 2, room.z + room.depth / 2];
        // Las zonas exteriores que se superponen quedan a alturas apenas distintas, en el orden del plano.
        if (outdoor && layout.lot) { this.buildGround(group, clipToLot(room, layout.lot.points), finish, -0.03 + order * 0.001); return; }
        const thickness = outdoor ? 0.1 : SLAB;
        // El exterior queda 2 cm más abajo para no pelear con el piso interior.
        this.mesh(group, meterBox(room.width, thickness, room.depth), outdoor ? this.surfaces.material(finish) : shade(room, this.surfaces.material(finish)), [middle[0], -thickness / 2 - (outdoor ? 0.02 : 0), middle[1]], { ground: true });
        if (outdoor) return;
        this.mesh(ceiling, meterBox(room.width, 0.04, room.depth), shade(room, this.surfaces.material("paint", "#fbfaf6")), [middle[0], floor.height - 0.02, middle[1]]);
        for (const { size, at, material, round } of fittings(room, floor, index + 1 < layout.floors.length)) {
          const surface = material === "cabinet" ? this.surfaces.material("cabinet") : material === "curtain" ? this.surfaces.material("curtain") : material === "wood" ? this.surfaces.material("planks") : new THREE.MeshStandardMaterial(plain[material]);
          const geometry = round ? new THREE.SphereGeometry(0.5, 24, 16).scale(...size) : meterBox(...size);
          this.mesh(material === "bulb" || at[1] > floor.height - 0.1 ? ceiling : group, geometry, surface, at);
        }
      });
      for (const segment of this.segments[index]) this.buildWall(group, ceiling, segment, floor.height, index, shade);
      if (index === 0 && layout.lot) {
        this.buildGround(group, layout.lot.points, "soil", -0.05);
        for (const side of fences) this.buildFence(group, side, gate && aligned(side, gate) ? "front" : "panels");
        if (gate) this.buildFence(group, gate, "gate");
      }
      this.house.add(group, ceiling);
      this.floors.push({ group, ceiling });
    });
    this.buildRoofs(layout);
    this.house.add(this.roofs);
    this.placeSun(layout);
  }

  private placeSun(layout: TourLayout) {
    const points = [...(layout.lot?.points ?? []), ...layout.floors.flatMap((floor) => floor.rooms.flatMap((room) => [{ x: room.x, z: room.z }, { x: room.x + room.width, z: room.z + room.depth }]))];
    const xs = points.map((point) => point.x), zs = points.map((point) => point.z);
    const center = new THREE.Vector3((Math.min(...xs) + Math.max(...xs)) / 2, 0, (Math.min(...zs) + Math.max(...zs)) / 2);
    const reach = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 2 + 2;
    this.sun.target.position.copy(center);
    this.sun.position.copy(center).add(new THREE.Vector3(0.5, 0.85, -0.62).multiplyScalar(reach * 2));
    Object.assign(this.sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.5, far: reach * 4 });
    this.sun.shadow.camera.updateProjectionMatrix();
  }

  /** Techo a dos aguas sobre cada volumen, con la cumbrera hacia el frente. */
  private buildRoofs(layout: TourLayout) {
    layout.floors.forEach((floor, index) => {
      const indoor = floor.rooms.filter((room) => room.kind !== "outdoor");
      const above = layout.floors[index + 1]?.rooms.filter((room) => room.kind !== "outdoor") ?? [];
      const upper = above.length ? bounds(above) : undefined;
      const open = upper ? indoor.filter((room) => {
        const x = room.x + room.width / 2, z = room.z + room.depth / 2;
        return x < upper.left || x > upper.right || z < upper.back || z > upper.front;
      }) : indoor;
      if (!open.length) return;
      const area = bounds(open), base = floorElevation(layout, index) + floor.height;
      // Contra el muro del piso superior el alero no sobresale.
      const back = upper && Math.abs(area.back - upper.front) < 0.1 ? 0 : OVERHANG, front = upper && Math.abs(area.front - upper.back) < 0.1 ? 0 : OVERHANG;
      const half = (area.right - area.left) / 2 + OVERHANG, middle = (area.left + area.right) / 2, rise = half * PITCH;
      const length = area.front - area.back + back + front, center = (area.back - back + area.front + front) / 2;
      const slope = Math.hypot(half, rise), angle = Math.atan2(rise, half), eave = base - OVERHANG * PITCH;
      for (const side of [-1, 1]) {
        const geometry = meterBox(slope + 0.03, 0.05, length), uv = geometry.getAttribute("uv");
        // Las ondas de la plancha bajan con la pendiente.
        for (let vertex = 0; vertex < uv.count; vertex += 1) uv.setXY(vertex, uv.getY(vertex), uv.getX(vertex));
        const plate = this.mesh(this.roofs, geometry, this.surfaces.material("roof", "#70757a"), [middle + (side * half) / 2, eave + rise / 2 + 0.05, center]);
        plate.rotation.z = -side * angle;
        for (const [end, shown] of [[area.back - back, back], [area.front + front, front]]) {
          if (!shown) continue;
          const board = this.mesh(this.roofs, new THREE.BoxGeometry(slope + 0.06, 0.17, 0.03), this.painted("#f4f3ef"), [middle + (side * half) / 2, eave + rise / 2 - 0.01, end]);
          board.rotation.z = -side * angle;
        }
        this.mesh(this.roofs, new THREE.BoxGeometry(0.03, 0.17, length), this.painted("#f4f3ef"), [middle + side * half, eave - 0.01, center]);
      }
      const inner = half - OVERHANG + WALL / 2, height = inner * PITCH + (OVERHANG - WALL / 2) * PITCH;
      const gable = new THREE.Shape([new THREE.Vector2(-inner, 0), new THREE.Vector2(inner, 0), new THREE.Vector2(inner, 0), new THREE.Vector2(0, height - (OVERHANG - WALL / 2) * PITCH + 0.02)]);
      for (const end of [area.back, area.front]) {
        const wall = this.mesh(this.roofs, new THREE.ShapeGeometry(gable), this.surfaces.material("stucco", (end === area.back && layout.rear_color) || layout.exterior_color), [middle, base, end + (end === area.front ? WALL / 2 : -WALL / 2)]);
        (wall.material as THREE.Material).side = THREE.DoubleSide;
      }
    });
  }

  private buildGround(group: THREE.Group, points: Point[], surface: SurfaceName, height: number) {
    if (points.length < 3) return;
    // La forma se dibuja en (x, -z) para que al acostarla quede mirando hacia arriba.
    const shape = new THREE.Shape(points.map((point) => new THREE.Vector2(point.x, -point.z)));
    this.mesh(group, new THREE.ShapeGeometry(shape), this.surfaces.material(surface), [0, height, 0], { ground: true }).rotation.x = -Math.PI / 2;
  }

  /** Muro de placas en los deslindes; reja de tablillas sobre muro blanco en el frente. */
  private buildFence(group: THREE.Group, side: LotSide, kind: "panels" | "front" | "gate") {
    const length = Math.hypot(side.to.x - side.from.x, side.to.z - side.from.z), fence = new THREE.Group();
    fence.position.set((side.from.x + side.to.x) / 2, -0.04, (side.from.z + side.to.z) / 2);
    fence.rotation.y = -Math.atan2(side.to.z - side.from.z, side.to.x - side.from.x);
    if (kind === "panels") this.mesh(fence, meterBox(length + 0.08, FENCE, 0.08), this.surfaces.material("panels"), [0, FENCE / 2, 0]);
    else {
      const bottom = kind === "gate" ? 0.08 : 0.75, metal = { color: "#1f2429", roughness: 0.5, metalness: 0.4 };
      if (kind === "front") {
        this.mesh(fence, meterBox(length, bottom, 0.15), this.surfaces.material("stucco", "#f3f2ee"), [0, bottom / 2, 0]);
        for (const end of [-1, 1]) this.mesh(fence, meterBox(0.28, FENCE + 0.05, 0.28), this.surfaces.material("stucco", "#f3f2ee"), [end * (length / 2 - 0.14), FENCE / 2, 0]);
      }
      const rows = Math.floor((FENCE - bottom) / 0.085);
      const slats = new THREE.InstancedMesh(new THREE.BoxGeometry(length, 0.045, 0.025), new THREE.MeshStandardMaterial(metal), rows);
      for (let row = 0; row < rows; row += 1) slats.setMatrixAt(row, new THREE.Matrix4().makeTranslation(0, bottom + 0.04 + row * 0.085, 0));
      slats.castShadow = slats.receiveShadow = true;
      fence.add(slats);
      const posts = Math.max(1, Math.round(length / 1.2));
      for (let post = 0; post <= posts; post += 1) this.mesh(fence, new THREE.BoxGeometry(0.05, FENCE - bottom, 0.05), new THREE.MeshStandardMaterial(metal), [-length / 2 + (length * post) / posts, (FENCE + bottom) / 2, 0]);
    }
    group.add(fence);
  }

  private buildWall(group: THREE.Group, ceiling: THREE.Group, segment: WallSegment, height: number, index: number, shade: (room: TourRoom, material: THREE.Material) => THREE.Material) {
    const fence = segment.kind === "fence";
    const length = segment.to - segment.from, middle = (segment.from + segment.to) / 2;
    const sides = [{ room: segment.before, sign: -1 }, { room: segment.after, sign: 1 }].map(({ room, sign }) => ({ sign, room: room && room.kind !== "outdoor" ? room : undefined }));
    const indoor = sides.some(({ room }) => room), outdoor = sides.some(({ room }) => !room);
    const along = segment.axis === "x", exterior = this.layout?.exterior_color ?? "#e4dccb", rear = this.layout?.rear_color || exterior;
    const surface = (room: TourRoom | undefined, color = exterior) => (fence ? this.surfaces.material("panels")
      : !room ? this.surfaces.material("stucco", color)
        : shade(room, room.kind === "bathroom" ? this.surfaces.material("wallTiles") : this.surfaces.material("paint", room.wall_color)));
    /** Caja en coordenadas del muro: a lo largo, alto y separación desde su eje. */
    const part = (parent: THREE.Object3D, size: [number, number, number], at: number, y: number, offset: number, material: THREE.Material) => this.mesh(
      parent, along ? new THREE.BoxGeometry(...size) : new THREE.BoxGeometry(size[2], size[1], size[0]), material,
      along ? [at, y, segment.at + offset] : [segment.at + offset, y, at],
    );
    // Solo se alarga en las esquinas; los tabiques no llegan a asomar por fuera.
    const extra = (end: number) => (this.segments[index].some((other) => other !== segment && other.axis === segment.axis && other.at === segment.at && (Math.abs(other.from - end) < 0.01 || Math.abs(other.to - end) < 0.01))
      ? 0.002 : WALL / 2 - (outdoor ? 0 : 0.01));
    const grow = segment.kind === "wall" ? { from: extra(segment.from), to: extra(segment.to) } : { from: 0, to: 0 };
    const piece = (bottom: number, top: number) => {
      if (top - bottom < 0.01) return;
      const depth = fence ? 0.05 : WALL, full = length + grow.from + grow.to, shift = (grow.to - grow.from) / 2;
      const edge = (color = exterior) => (outdoor ? surface(undefined, color) : this.surfaces.material("paint", sides[0].room?.wall_color ?? sides[1].room?.wall_color));
      // El frente es z creciente: lo que mira hacia z decreciente es el muro trasero.
      const before = surface(sides[0].room, along ? rear : exterior), after = surface(sides[1].room);
      // Caras de BoxGeometry: +x, -x, +y, -y, +z, -z.
      const faces = along ? [edge(), edge(), edge(), edge(), after, before] : [after, before, edge(), edge(), edge(), edge(rear)];
      this.mesh(group, meterBox(along ? full : depth, top - bottom, along ? depth : full), faces, [along ? middle + shift : segment.at, (bottom + top) / 2, along ? segment.at : middle + shift]);
    };
    if (fence) { piece(0, FENCE); return; }
    if (!indoor) return;
    // El muro exterior tapa el canto de la losa entre pisos.
    if (outdoor && index > 0) piece(-SLAB, 0);
    if (segment.kind === "wall") piece(0, height);
    else if (segment.kind !== "open") piece(Math.min(DOOR_TOP, height), height);
    for (const { room, sign } of sides) {
      if (!room || segment.kind === "open") continue;
      part(ceiling, [length, 0.05, 0.03], middle, height - 0.065, sign * (WALL / 2 + 0.014), this.painted("#faf9f5"));
      if (room.kind !== "bathroom" && (segment.kind === "wall" || segment.kind === "window")) part(group, [length, 0.08, 0.014], middle, 0.04, sign * (WALL / 2 + 0.006), this.painted("#f3f1ea"));
    }
    if (segment.kind === "window" || segment.kind === "glass_door") {
      const sill = segment.kind === "window" ? SILL : 0, tall = DOOR_TOP - sill, center = (DOOR_TOP + sill) / 2;
      piece(0, sill);
      const pane = part(group, [length, tall, 0.012], middle, center, 0, new THREE.MeshStandardMaterial({ color: "#cfe3ea", transparent: true, opacity: 0.16, roughness: 0.03, metalness: 0.1, depthWrite: false }));
      pane.userData.glass = true;
      pane.castShadow = false;
      const frame = 0.05;
      for (const y of [sill + frame / 2, DOOR_TOP - frame / 2]) part(group, [length, frame, 0.075], middle, y, 0, this.painted("#fbfbf9"));
      for (const at of [segment.from + frame / 2, segment.to - frame / 2, ...(length > 0.75 ? [middle] : [])]) part(group, [frame, tall, 0.07], at, center, 0, this.painted("#fbfbf9"));
      // Cortina enrollable a media altura en dormitorios y estar.
      for (const { room, sign } of sides) {
        if (segment.kind !== "window" || !room || (room.kind !== "bedroom" && room.kind !== "living")) continue;
        const drop = tall * 0.42, blind = new THREE.Group();
        const cloth = this.mesh(blind, meterBox(length + 0.08, drop, 0.012), this.surfaces.material("blind"), [0, 0, 0]);
        cloth.castShadow = false;
        this.mesh(blind, new THREE.BoxGeometry(length + 0.1, 0.06, 0.06), this.painted("#3c3733"), [0, drop / 2, 0]);
        const offset = sign * (WALL / 2 + 0.045);
        blind.position.set(along ? middle : segment.at + offset, DOOR_TOP - drop / 2, along ? segment.at + offset : middle);
        if (!along) blind.rotation.y = Math.PI / 2;
        group.add(blind);
      }
    }
    if (segment.kind === "door") {
      for (const at of [segment.from + 0.02, segment.to - 0.02]) part(group, [0.04, DOOR_TOP, WALL + 0.05], at, DOOR_TOP / 2, 0, this.painted("#fbfaf7"));
      part(group, [length, 0.04, WALL + 0.05], middle, DOOR_TOP - 0.02, 0, this.painted("#fbfaf7"));
      // La hoja queda abierta hacia el recinto, para no tapar el paso.
      const inside = sides.find(({ room }) => room && room.kind !== "hall" && room.kind !== "stairs") ?? sides.find(({ room }) => room)!;
      const width = length - 0.08, leaf = new THREE.Group(), angle = THREE.MathUtils.degToRad(82);
      const room = inside.room!, low = along ? room.x : room.z, high = along ? room.x + room.width : room.z + room.depth;
      // Bisagra en el lado más cercano a un rincón.
      const hinge = segment.from - low <= high - segment.to ? 1 : -1;
      this.mesh(leaf, new THREE.BoxGeometry(width, DOOR_TOP - 0.06, 0.04), this.painted("#f8f7f3", 0.5), [width / 2, (DOOR_TOP - 0.06) / 2 + 0.01, 0]);
      for (const face of [-1, 1]) this.mesh(leaf, new THREE.SphereGeometry(0.03, 16, 12), new THREE.MeshStandardMaterial(plain.steel), [width - 0.07, 1, face * 0.05]);
      const at = hinge > 0 ? segment.from + 0.04 : segment.to - 0.04;
      leaf.position.set(along ? at : segment.at + inside.sign * 0.05, 0, along ? segment.at + inside.sign * 0.05 : at);
      const [dx, dz] = along ? [hinge * Math.cos(angle), inside.sign * Math.sin(angle)] : [inside.sign * Math.sin(angle), hinge * Math.cos(angle)];
      leaf.rotation.y = -Math.atan2(dz, dx);
      group.add(leaf);
    }
  }
}
