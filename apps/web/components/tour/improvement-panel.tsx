"use client";

import { FormEvent, useState } from "react";
import { summarizeBudget } from "@/lib/tour/layout";
import {
  categoryLabels, priorityLabels, statusColors, statusLabels,
  type Improvement, type ImprovementDraft, type Spot, type TourLayout,
} from "@/lib/tour/types";

const money = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });

function options(labels: Record<string, string>) {
  return Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>);
}

function place(layout: TourLayout, spot: Spot) {
  const floor = layout.floors[spot.floor_index];
  const room = floor?.rooms.find((item) => item.id === spot.room_id);
  return [room?.name ?? "Sin recinto", layout.floors.length > 1 ? floor?.name : ""].filter(Boolean).join(" · ");
}

/** Acepta "$1.250.000", "1250000" o vacío. */
function amount(value: FormDataEntryValue | null): number | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits ? Number(digits) : null;
}

export function ImprovementForm({ layout, spot, improvement, saving, onSave, onCancel, onMove, onDelete }: {
  layout: TourLayout; spot: Spot; improvement?: Improvement; saving: boolean;
  onSave: (draft: ImprovementDraft) => void; onCancel: () => void; onMove: () => void; onDelete: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    onSave({
      floor_index: spot.floor_index, room_id: spot.room_id, x: spot.x, y: spot.y, z: spot.z,
      title: String(data.get("title") ?? "").trim(), notes: String(data.get("notes") ?? "").trim(),
      category: data.get("category") as ImprovementDraft["category"],
      status: data.get("status") as ImprovementDraft["status"],
      priority: data.get("priority") as ImprovementDraft["priority"],
      estimated_amount_minor: amount(data.get("estimated")) ?? 0, actual_amount_minor: amount(data.get("actual")),
    });
  }
  const pesos = (value: number | null | undefined) => (value == null ? "" : new Intl.NumberFormat("es-CL").format(value));
  return <form className="tour-form" onSubmit={submit}>
    <div className="tour-form-heading"><h2>{improvement ? "Editar mejora" : "Nueva mejora"}</h2><p>{place(layout, spot)} <button className="text-button" type="button" onClick={onMove}>Cambiar ubicación</button></p></div>
    <label className="full-field">Qué quieres hacer<input name="title" required minLength={3} maxLength={200} defaultValue={improvement?.title} placeholder="Ej. Pintar muros del estar" autoFocus /></label>
    <label>Presupuesto (CLP)<input name="estimated" inputMode="numeric" defaultValue={pesos(improvement?.estimated_amount_minor)} placeholder="Ej. 180.000" /></label>
    <label>Costo real (CLP)<input name="actual" inputMode="numeric" defaultValue={pesos(improvement?.actual_amount_minor)} placeholder="Al pagar" /></label>
    <label>Categoría<select name="category" defaultValue={improvement?.category ?? "paint"}>{options(categoryLabels)}</select></label>
    <label>Estado<select name="status" defaultValue={improvement?.status ?? "idea"}>{options(statusLabels)}</select></label>
    <label>Prioridad<select name="priority" defaultValue={improvement?.priority ?? "medium"}>{options(priorityLabels)}</select></label>
    <label className="full-field">Notas<textarea name="notes" rows={3} maxLength={4000} defaultValue={improvement?.notes} placeholder="Materiales, medidas, maestro que cotizó" /></label>
    <div className="tour-form-actions"><button className="primary-button" type="submit" disabled={saving}>{saving ? "Guardando…" : "Guardar mejora"}</button><button className="secondary-button" type="button" onClick={onCancel}>Cancelar</button>
      {improvement ? <button className="text-button tour-delete" type="button" disabled={saving} onClick={() => (confirming ? onDelete() : setConfirming(true))}>{confirming ? "Confirmar eliminación" : "Eliminar"}</button> : null}</div>
  </form>;
}

export function ImprovementList({ layout, improvements, selected, onSelect, onEdit }: {
  layout: TourLayout; improvements: Improvement[]; selected: string;
  onSelect: (item: Improvement) => void; onEdit: (item: Improvement) => void;
}) {
  const summary = summarizeBudget(improvements);
  const byRoom = new Map<string, number>();
  for (const item of improvements) {
    if (item.status === "discarded") continue;
    byRoom.set(place(layout, item), (byRoom.get(place(layout, item)) ?? 0) + item.estimated_amount_minor);
  }
  const rooms = [...byRoom].filter(([, total]) => total > 0).sort((a, b) => b[1] - a[1]);
  return <>
    <dl className="tour-budget"><div><dt>Presupuesto total</dt><dd>{money.format(summary.estimated)}</dd></div><div><dt>Comprometido</dt><dd>{money.format(summary.committed)}</dd></div><div><dt>Gastado</dt><dd>{money.format(summary.spent)}</dd></div></dl>
    {!improvements.length ? <div className="empty-state compact"><h3>Aún no hay mejoras</h3><p>Pulsa «Agregar mejora» y marca en la casa dónde va.</p></div> : null}
    <ol className="tour-list">{improvements.map((item, index) => <li key={item.id} className={item.id === selected ? "is-selected" : ""}>
      <button type="button" className="tour-item" aria-pressed={item.id === selected} onClick={() => onSelect(item)}>
        <span className="tour-number" style={{ background: statusColors[item.status] }}>{index + 1}</span>
        <span className="tour-item-copy"><strong>{item.title}</strong><small>{place(layout, item)}</small><small>{statusLabels[item.status]} · {categoryLabels[item.category]}{item.priority === "high" ? " · Prioridad alta" : ""}</small></span>
        <span className="tour-item-cost">{item.estimated_amount_minor ? money.format(item.estimated_amount_minor) : "Sin presupuesto"}{item.actual_amount_minor != null ? <small>Real {money.format(item.actual_amount_minor)}</small> : null}</span>
      </button>
      {item.id === selected ? <div className="tour-item-detail">{item.notes ? <p>{item.notes}</p> : null}<button className="secondary-button" type="button" onClick={() => onEdit(item)}>Editar</button></div> : null}
    </li>)}</ol>
    {rooms.length > 1 ? <section className="tour-by-room"><h3>Presupuesto por recinto</h3><dl>{rooms.map(([name, total]) => <div key={name}><dt>{name}</dt><dd>{money.format(total)}</dd></div>)}</dl></section> : null}
  </>;
}
