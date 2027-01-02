export type RoomKind = "living" | "kitchen" | "bedroom" | "bathroom" | "hall" | "stairs" | "storage" | "outdoor" | "other";
export type RoomFinish = "ceramic" | "wood" | "carpet" | "concrete" | "grass" | "soil";
export type OpeningKind = "door" | "window" | "glass_door" | "passage" | "open";
/** "x": el muro corre a lo ancho (z constante). "z": el muro corre a lo largo (x constante). */
export type Axis = "x" | "z";

export type TourRoom = {
  id: string; name: string; kind: RoomKind;
  x: number; z: number; width: number; depth: number;
  wall_color: string; finish: RoomFinish;
};
export type TourOpening = { id: string; kind: OpeningKind; axis: Axis; at: number; center: number; width: number };
export type TourFloor = { name: string; height: number; rooms: TourRoom[]; openings: TourOpening[] };
export type Point = { x: number; z: number };
/** Deslindes del terreno en orden. El portón abre el tramo más cercano a su centro. */
export type TourLot = { points: Point[]; gate: (Point & { width: number }) | null };
export type TourLayout = {
  approximate: boolean;
  exterior_color: string;
  /** Color del muro trasero, si es distinto al resto de la fachada. */
  rear_color?: string;
  lot: TourLot | null;
  floors: TourFloor[];
  photos: Array<{ document_id: string; room_id: string }>;
};

export type ImprovementCategory =
  | "paint" | "flooring" | "kitchen" | "bathroom" | "electrical" | "plumbing"
  | "openings" | "outdoor" | "furniture" | "security" | "repair" | "other";
export type ImprovementStatus = "idea" | "quoted" | "approved" | "done" | "discarded";
export type ImprovementPriority = "low" | "medium" | "high";

export type Spot = { floor_index: number; room_id: string; x: number; y: number; z: number };
export type ImprovementDraft = Spot & {
  title: string; notes: string;
  category: ImprovementCategory; status: ImprovementStatus; priority: ImprovementPriority;
  estimated_amount_minor: number; actual_amount_minor: number | null;
};
export type Improvement = ImprovementDraft & {
  id: string; property_id: string; currency_code: string;
  created_at: string; updated_at: string; version: number;
};

export const roomKindLabels: Record<RoomKind, string> = {
  living: "Estar / comedor", kitchen: "Cocina", bedroom: "Dormitorio", bathroom: "Baño", hall: "Pasillo",
  stairs: "Escalera", storage: "Bodega / clóset", outdoor: "Exterior", other: "Otro",
};
export const finishLabels: Record<RoomFinish, string> = {
  ceramic: "Cerámica", wood: "Madera / flotante", carpet: "Alfombra", concrete: "Hormigón", grass: "Pasto", soil: "Tierra / gravilla",
};
export const openingLabels: Record<OpeningKind, string> = { door: "Puerta", window: "Ventana", glass_door: "Ventanal", passage: "Vano con dintel", open: "Sin muro" };
export const categoryLabels: Record<ImprovementCategory, string> = {
  paint: "Pintura", flooring: "Pisos", kitchen: "Cocina", bathroom: "Baño", electrical: "Electricidad",
  plumbing: "Gasfitería", openings: "Puertas y ventanas", outdoor: "Exterior", furniture: "Muebles",
  security: "Seguridad", repair: "Reparación", other: "Otro",
};
export const statusLabels: Record<ImprovementStatus, string> = {
  idea: "Idea", quoted: "Cotizada", approved: "Aprobada", done: "Realizada", discarded: "Descartada",
};
export const statusColors: Record<ImprovementStatus, string> = {
  idea: "#a86a00", quoted: "#2f5fa8", approved: "#7a3fa0", done: "#246b4b", discarded: "#6c746f",
};
export const priorityLabels: Record<ImprovementPriority, string> = { low: "Baja", medium: "Media", high: "Alta" };
