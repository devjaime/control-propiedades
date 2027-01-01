"use client";

import { ChangeEvent, useRef, useState } from "react";
import { formatBytes, uploadDocumentDirect } from "@/lib/api";
import type { TourLayout, TourRoom } from "@/lib/tour/types";
import type { Document } from "@/lib/types";

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const source = (id: string) => `/api/v1/documents/${id}/download?inline=1`;

export function PhotoPanel({ propertyID, layout, room, documents, blocked, onRoom, onPhotos, onUploaded }: {
  propertyID: string; layout: TourLayout; room: TourRoom; documents: Document[]; blocked: boolean;
  onRoom: (id: string) => void; onPhotos: (photos: TourLayout["photos"]) => Promise<boolean>; onUploaded: (document: Document) => void;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Document | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const images = documents.filter((item) => item.mime_type.startsWith("image/"));
  const located = new Set(layout.photos.map((photo) => photo.document_id));
  const here = images.filter((item) => layout.photos.some((photo) => photo.document_id === item.id && photo.room_id === room.id));
  const loose = images.filter((item) => !located.has(item.id));

  async function save(photos: TourLayout["photos"]) { setBusy(true); await onPhotos(photos); setBusy(false); }
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget, files = [...(input.files ?? [])];
    if (!files.length) return;
    setBusy(true);
    const added: TourLayout["photos"] = [], failures: string[] = [];
    for (const [index, file] of files.entries()) {
      setMessage(`Subiendo ${index + 1} de ${files.length}…`);
      if (file.size > MAX_UPLOAD_BYTES) { failures.push(`${file.name} pesa ${formatBytes(file.size)} y el máximo es 50 MB.`); continue; }
      try {
        const { document } = await uploadDocumentDirect<{ document: Document }>(propertyID, file, {
          displayName: `${room.name} - ${file.name}`, documentType: "photo", tags: ["recorrido"],
        });
        onUploaded(document);
        added.push({ document_id: document.id, room_id: room.id });
      } catch (caught) { failures.push(`${file.name}: ${caught instanceof Error ? caught.message : "no se pudo subir."}`); }
    }
    if (added.length) await onPhotos([...layout.photos, ...added]);
    input.value = "";
    setMessage(failures.join(" "));
    setBusy(false);
  }
  function show(document: Document) { setOpen(document); dialog.current?.showModal(); }

  return <div className="tour-photos">
    <label>Recinto<select value={room.id} onChange={(event) => onRoom(event.target.value)}>{layout.floors.map((floor) => <optgroup key={floor.name} label={floor.name}>{floor.rooms.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>)}</select></label>
    {blocked ? <p className="tour-hint">Guarda o descarta los cambios del plano para ubicar fotos.</p> : null}
    {here.length ? <ul className="tour-photo-grid">{here.map((item) => <li key={item.id}><button type="button" onClick={() => show(item)} aria-label={`Ampliar ${item.display_name}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- archivo privado con redirección firmada */}
      <img src={source(item.id)} alt={item.display_name} loading="lazy" /></button><button className="text-button" type="button" disabled={busy || blocked} onClick={() => save(layout.photos.filter((photo) => photo.document_id !== item.id))}>Quitar</button></li>)}</ul>
      : <p className="tour-hint">Todavía no hay fotos en {room.name}.</p>}
    <label>Subir fotos de {room.name}<input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy || blocked} onChange={upload} /></label>
    {message ? <p className="tour-hint" role="status">{message}</p> : null}
    {loose.length ? <details><summary>Usar fotos ya guardadas ({loose.length})</summary><ul className="tour-photo-grid">{loose.map((item) => <li key={item.id}><button type="button" onClick={() => show(item)} aria-label={`Ampliar ${item.display_name}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- archivo privado con redirección firmada */}
      <img src={source(item.id)} alt={item.display_name} loading="lazy" /></button><button className="text-button" type="button" disabled={busy || blocked} onClick={() => save([...layout.photos, { document_id: item.id, room_id: room.id }])}>Poner aquí</button></li>)}</ul></details> : null}
    <dialog className="tour-dialog" ref={dialog} onClose={() => setOpen(null)}>{open ? <>
      {/* eslint-disable-next-line @next/next/no-img-element -- archivo privado con redirección firmada */}
      <img src={source(open.id)} alt={open.display_name} /><p>{open.display_name}</p></> : null}<button className="secondary-button" type="button" onClick={() => dialog.current?.close()}>Cerrar</button></dialog>
  </div>;
}
