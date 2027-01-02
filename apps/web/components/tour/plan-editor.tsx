"use client";

import { useState } from "react";
import { moveWall, replaceFloor, roomOpenings, sideLabels, sideLine, type Side } from "@/lib/tour/edit";
import { indoorArea, newRoom, wallSegments } from "@/lib/tour/layout";
import { clipToLot, lotSides, polygonArea, rectangularLot, sideLength } from "@/lib/tour/lot";
import { finishLabels, openingLabels, roomKindLabels, type TourFloor, type TourLayout, type TourLot, type TourOpening, type TourRoom } from "@/lib/tour/types";

const meters = new Intl.NumberFormat("es-CL", { maximumFractionDigits: 2 });

/** Campo en metros: confirma al salir o con Enter y acepta coma decimal. */
function MeterField({ label, value, min, onCommit }: { label: string; value: number; min: number; onCommit: (value: number) => boolean }) {
  return <label>{label}<input key={value} inputMode="decimal" defaultValue={meters.format(value)}
    onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
    onBlur={(event) => {
      const next = Math.round(Number(event.currentTarget.value.trim().replace(",", ".")) * 100) / 100;
      if (next === value) return;
      if (!Number.isFinite(next) || next < min || !onCommit(next)) event.currentTarget.value = meters.format(value);
    }} /></label>;
}

function Plan({ floor, lot, selected, onSelect }: { floor: TourFloor; lot: TourLot | null; selected: string; onSelect: (id: string) => void }) {
  const framed = lot ? floor.rooms.filter((room) => room.kind !== "outdoor") : floor.rooms, corners = lot?.points ?? [];
  const xs = [...corners.map((point) => point.x), ...framed.flatMap((room) => [room.x, room.x + room.width])];
  const zs = [...corners.map((point) => point.z), ...framed.flatMap((room) => [room.z, room.z + room.depth])];
  const left = Math.min(...xs), top = Math.min(...zs), right = Math.max(...xs), bottom = Math.max(...zs);
  const path = (points: TourLot["points"]) => points.map((point) => `${point.x},${point.z}`).join(" ");
  return <svg className="tour-plan" viewBox={`${left - 0.2} ${top - 0.2} ${right - left + 0.4} ${bottom - top + 0.4}`} role="group" aria-label={`Plano de ${floor.name}`}>
    {lot ? <polygon className="plan-lot" points={path(lot.points)} /> : null}
    {floor.rooms.map((room) => <g key={room.id} role="button" tabIndex={0} aria-label={room.name} aria-pressed={room.id === selected} onClick={() => onSelect(room.id)}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(room.id); } }}>
      {lot && room.kind === "outdoor" ? <polygon points={path(clipToLot(room, lot.points))} className={`is-outdoor ${room.id === selected ? "is-selected" : ""}`} /> : <rect x={room.x} y={room.z} width={room.width} height={room.depth} className={`${room.kind === "outdoor" ? "is-outdoor" : ""} ${room.id === selected ? "is-selected" : ""}`} />}
      <text x={room.x + room.width / 2} y={room.z + room.depth / 2} fontSize={Math.min(0.32, (room.width / Math.max(room.name.length, 1)) * 1.7)}>{room.name}</text></g>)}
    {wallSegments(floor).filter((item) => !lot || item.kind !== "fence").map((item) => {
      const ends = item.axis === "x" ? { x1: item.from, x2: item.to, y1: item.at, y2: item.at } : { y1: item.from, y2: item.to, x1: item.at, x2: item.at };
      return <line key={`${item.axis}${item.at}-${item.from}`} className={`plan-${item.kind}`} {...ends} />;
    })}
  </svg>;
}

export function PlanEditor({ layout, floorIndex, roomID, dirty, saving, onRoom, onChange, onSave, onDiscard }: {
  layout: TourLayout; floorIndex: number; roomID: string; dirty: boolean; saving: boolean;
  onRoom: (id: string) => void; onChange: (layout: TourLayout) => void; onSave: () => void; onDiscard: () => void;
}) {
  const [notice, setNotice] = useState("");
  const [side, setSide] = useState<Side>("front");
  const [kind, setKind] = useState<TourOpening["kind"]>("window");
  const floor = layout.floors[floorIndex];
  const room = floor.rooms.find((item) => item.id === roomID) ?? floor.rooms[0];

  const setFloor = (next: TourFloor) => { setNotice(""); onChange(replaceFloor(layout, floorIndex, next)); return true; };
  const patchRoom = (changes: Partial<TourRoom>) => setFloor({ ...floor, rooms: floor.rooms.map((item) => (item.id === room.id ? { ...item, ...changes } : item)) });
  const patchOpening = (id: string, changes: Partial<TourOpening>) => setFloor({ ...floor, openings: floor.openings.map((item) => (item.id === id ? { ...item, ...changes } : item)) });
  function resize(edge: "right" | "front", size: number) {
    const line = sideLine(room, edge);
    const next = moveWall(floor, line.axis, line.at, (edge === "right" ? room.x : room.z) + size);
    if (!next) { setNotice("Ese cambio deja sin espacio a un recinto vecino. Achica primero el otro."); return false; }
    return setFloor(next);
  }
  const setLot = (lot: TourLot | null) => { onChange({ ...layout, lot }); return true; };
  const patchCorner = (index: number, changes: Partial<TourLot["points"][number]>) => layout.lot !== null
    && setLot({ ...layout.lot, points: layout.lot.points.map((point, position) => (position === index ? { ...point, ...changes } : point)) });
  function splitSide(index: number) {
    if (!layout.lot || layout.lot.points.length >= 30) return;
    const { from, to } = lotSides(layout.lot)[index], middle = (a: number, b: number) => Math.round((a + b) * 50) / 100;
    setLot({ ...layout.lot, points: layout.lot.points.toSpliced(index + 1, 0, { x: middle(from.x, to.x), z: middle(from.z, to.z) }) });
  }
  function addOpening() {
    const line = sideLine(room, side);
    const width = Math.min(kind === "door" ? 0.8 : 1.2, line.to - line.from - 0.1);
    setFloor({ ...floor, openings: [...floor.openings, { id: crypto.randomUUID(), kind, axis: line.axis, at: line.at, center: (line.from + line.to) / 2, width }] });
  }
  function addRoom() {
    const right = Math.max(...floor.rooms.map((item) => item.x + item.width));
    const added = newRoom(crypto.randomUUID(), "Recinto nuevo", "other", Math.round(right * 100) / 100, 0, 2, 2);
    setFloor({ ...floor, rooms: [...floor.rooms, added] });
    onRoom(added.id);
  }
  function addFloor() {
    const indoor = floor.rooms.filter((item) => item.kind !== "outdoor");
    const width = Math.max(...indoor.map((item) => item.x + item.width), 3), depth = Math.max(...indoor.map((item) => item.z + item.depth), 3);
    onChange({ ...layout, floors: [...layout.floors, { name: `Piso ${layout.floors.length + 1}`, height: 2.4, openings: [], rooms: [newRoom(crypto.randomUUID(), "Recinto nuevo", "other", 0, 0, width, depth)] }] });
  }

  return <div className="tour-plan-editor">
    <p className="tour-hint">{meters.format(indoorArea(layout))} m² interiores. Elige un recinto y corrige sus medidas; los muros compartidos se mueven juntos.</p>
    <Plan floor={floor} lot={floorIndex === 0 ? layout.lot : null} selected={room.id} onSelect={onRoom} />
    {notice ? <p className="form-error" role="alert">{notice}</p> : null}
    <div className="tour-fields" key={room.id}>
      <label className="full-field">Nombre<input key={room.name} defaultValue={room.name} maxLength={80} onBlur={(event) => { const name = event.currentTarget.value.trim(); if (name && name !== room.name) patchRoom({ name }); else event.currentTarget.value = room.name; }} /></label>
      <MeterField label="Ancho (m)" value={room.width} min={0.3} onCommit={(value) => resize("right", value)} />
      <MeterField label="Largo (m)" value={room.depth} min={0.3} onCommit={(value) => resize("front", value)} />
      <MeterField label="Posición a lo ancho (m)" value={room.x} min={-100} onCommit={(value) => patchRoom({ x: value })} />
      <MeterField label="Posición a lo largo (m)" value={room.z} min={-100} onCommit={(value) => patchRoom({ z: value })} />
      <label>Tipo<select value={room.kind} onChange={(event) => patchRoom({ kind: event.target.value as TourRoom["kind"] })}>{Object.entries(roomKindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>Piso<select value={room.finish} onChange={(event) => patchRoom({ finish: event.target.value as TourRoom["finish"] })}>{Object.entries(finishLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {room.kind !== "outdoor" ? <label>Color de muros<input type="color" value={room.wall_color} onChange={(event) => patchRoom({ wall_color: event.target.value })} /></label> : null}
      <MeterField label="Altura del piso (m)" value={floor.height} min={1.8} onCommit={(value) => value <= 6 && setFloor({ ...floor, height: value })} />
    </div>
    <h3>Puertas y ventanas de {room.name}</h3>
    <ul className="tour-openings">{roomOpenings(floor, room).map(({ opening, side: wall }) => {
      const line = sideLine(room, wall);
      return <li key={opening.id}><strong>{openingLabels[opening.kind]} · {sideLabels[wall].toLowerCase()}</strong>
        <MeterField label="Ancho (m)" value={opening.width} min={0.2} onCommit={(width) => width <= 12 && patchOpening(opening.id, { width })} />
        <MeterField label="Centro desde la esquina (m)" value={Math.round((opening.center - line.from) * 100) / 100} min={0.05} onCommit={(value) => line.from + value < line.to && patchOpening(opening.id, { center: Math.round((line.from + value) * 100) / 100 })} />
        <button className="text-button" type="button" onClick={() => setFloor({ ...floor, openings: floor.openings.filter((item) => item.id !== opening.id) })}>Quitar</button></li>;
    })}</ul>
    <div className="tour-add-opening"><select aria-label="Tipo de abertura" value={kind} onChange={(event) => setKind(event.target.value as TourOpening["kind"])}>{Object.entries(openingLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
      <select aria-label="Muro" value={side} onChange={(event) => setSide(event.target.value as Side)}>{Object.entries(sideLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><button className="secondary-button" type="button" onClick={addOpening}>Agregar</button></div>
    <div className="tour-plan-actions"><button className="text-button" type="button" onClick={addRoom}>Agregar recinto</button>{layout.floors.length < 5 ? <button className="text-button" type="button" onClick={addFloor}>Agregar piso</button> : null}
      {floor.rooms.length > 1 ? <button className="text-button" type="button" onClick={() => setFloor({ ...floor, rooms: floor.rooms.filter((item) => item.id !== room.id) })}>Quitar {room.name}</button> : null}</div>
    <details className="tour-lot"><summary>Terreno{layout.lot ? ` · ${meters.format(polygonArea(layout.lot.points))} m²` : ""}</summary>
      {layout.lot ? <><p className="tour-hint">Esquinas del terreno en orden, medidas desde la esquina trasera izquierda de la casa. «Largo» es la distancia hasta la esquina siguiente.</p>
        <ol>{lotSides(layout.lot).map((side, index) => <li key={index}>
          <MeterField label="A lo ancho (m)" value={side.from.x} min={-150} onCommit={(x) => x <= 150 && patchCorner(index, { x })} />
          <MeterField label="A lo largo (m)" value={side.from.z} min={-150} onCommit={(z) => z <= 150 && patchCorner(index, { z })} />
          <span>Largo {meters.format(sideLength(side))} m</span>
          <span><button className="text-button" type="button" onClick={() => splitSide(index)}>Dividir tramo</button>{layout.lot!.points.length > 3 ? <button className="text-button" type="button" onClick={() => setLot({ ...layout.lot!, points: layout.lot!.points.filter((_, position) => position !== index) })}>Quitar esquina</button> : null}</span>
        </li>)}</ol><button className="text-button" type="button" onClick={() => setLot(null)}>Quitar deslindes</button></>
        : <button className="secondary-button" type="button" onClick={() => setLot(rectangularLot(layout))}>Definir deslindes</button>}</details>
    <label>Color exterior de la casa<input type="color" value={layout.exterior_color} onChange={(event) => onChange({ ...layout, exterior_color: event.target.value })} /></label>
    <label>Color del muro trasero<input type="color" value={layout.rear_color || layout.exterior_color} onChange={(event) => onChange({ ...layout, rear_color: event.target.value })} /></label>
    <label className="inline-check"><input type="checkbox" checked={!layout.approximate} onChange={(event) => onChange({ ...layout, approximate: !event.target.checked })} />Las medidas están confirmadas</label>
    <div className="tour-form-actions tour-save-bar"><button className="primary-button" type="button" disabled={!dirty || saving} onClick={onSave}>{saving ? "Guardando…" : "Guardar plano"}</button>{dirty ? <button className="secondary-button" type="button" onClick={onDiscard}>Descartar cambios</button> : null}</div>
  </div>;
}
