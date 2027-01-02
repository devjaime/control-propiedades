"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { doca63Layout, emptyLayout } from "@/lib/tour/layout";
import type { TourMode } from "@/lib/tour/scene";
import type { Improvement, ImprovementDraft, Spot, TourLayout, TourRoom } from "@/lib/tour/types";
import type { Document, Property, User } from "@/lib/types";
import { AppHeader } from "../app-header";
import { ImprovementForm, ImprovementList } from "./improvement-panel";
import { PhotoPanel } from "./photo-panel";
import { PlanEditor } from "./plan-editor";
import type { FocusRequest } from "./tour-stage";

const TourStage = dynamic(() => import("./tour-stage").then((module) => module.TourStage), {
  ssr: false, loading: () => <p className="tour-loading">Armando la casa…</p>,
});

type Tab = "improvements" | "photos" | "plan";
const tabs: Record<Tab, string> = { improvements: "Mejoras", photos: "Fotos", plan: "Plano" };

export function PropertyTour({ id }: { id: string }) {
  const [account, setAccount] = useState<{ user: User; property: Property } | null>(null);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [saved, setSaved] = useState<{ layout: TourLayout; version: number } | null>(null);
  const [layout, setLayout] = useState<TourLayout | null>(null);
  const [improvements, setImprovements] = useState<Improvement[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<Tab>("improvements");
  const [mode, setMode] = useState<TourMode>("model");
  const [floor, setFloor] = useState(0);
  const [roof, setRoof] = useState(true);
  const [roomID, setRoomID] = useState("");
  const [here, setHere] = useState<TourRoom | undefined>();
  const [placing, setPlacing] = useState(false);
  const [draft, setDraft] = useState<Spot | null>(null);
  const [editing, setEditing] = useState<Improvement | null>(null);
  const [selected, setSelected] = useState("");
  const [focus, setFocus] = useState<FocusRequest | null>(null);

  useEffect(() => {
    Promise.all([
      api<{ user: User }>("/me"),
      api<{ property: Property }>(`/properties/${id}`),
      api<{ layout: TourLayout | null; layout_version: number; improvements: Improvement[] }>(`/properties/${id}/tour`),
      api<{ documents: Document[] }>(`/documents?property_id=${encodeURIComponent(id)}`),
    ]).then(([me, property, tour, files]) => {
      setAccount({ user: me.user, property: property.property });
      if (tour.layout) {
        setSaved({ layout: tour.layout, version: tour.layout_version });
        setLayout(tour.layout);
        setFloor(tour.layout.floors.length - 1);
      }
      setImprovements(tour.improvements);
      setDocuments(files.documents);
    }).catch((caught) => setError(caught instanceof Error ? caught.message : "No fue posible cargar el recorrido."));
  }, [id]);

  if (!account) return <main className="loading-screen">{error || "Cargando recorrido…"}</main>;
  async function run(action: () => Promise<void>): Promise<boolean> {
    setSaving(true); setError("");
    try { await action(); return true; }
    catch (caught) { setError(caught instanceof Error ? caught.message : "No fue posible guardar los cambios."); return false; }
    finally { setSaving(false); }
  }
  const saveLayout = (next: TourLayout, version: number) => run(async () => {
    const result = await api<{ layout: TourLayout; layout_version: number }>(`/properties/${id}/tour`, { method: "PUT", body: JSON.stringify({ layout: next, version }) });
    setSaved({ layout: result.layout, version: result.layout_version });
    setLayout(result.layout);
  });
  if (!layout || !saved) {
    const start = async (initial: TourLayout) => { if (await saveLayout(initial, 0)) setFloor(initial.floors.length - 1); };
    return <><AppHeader organization={account.user.organization} /><main className="app-main tour-page">
      <Link className="back-link" href={`/propiedades/${id}`}>← {account.property.name}</Link>
      <section className="tour-start"><h1 className="form-title">Recorrido y mejoras</h1><p>Elige el plano de partida. Después puedes cambiar medidas, recintos, puertas y colores.</p>
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <div><button className="primary-button" type="button" disabled={saving} onClick={() => start(doca63Layout())}>Casa DOCA 63, dos pisos</button><button className="secondary-button" type="button" disabled={saving} onClick={() => start(emptyLayout())}>Empezar desde cero</button></div></section>
    </main></>;
  }

  const dirty = layout !== saved.layout;
  const rooms = layout.floors.flatMap((item) => item.rooms);
  const room = rooms.find((item) => item.id === roomID) ?? layout.floors[floor].rooms[0];

  const closeForm = () => { setDraft(null); setEditing(null); setPlacing(false); };
  const saveImprovement = (values: ImprovementDraft) => run(async () => {
    const result = editing
      ? await api<{ improvement: Improvement }>(`/improvements/${editing.id}`, { method: "PATCH", body: JSON.stringify({ ...values, version: editing.version }) })
      : await api<{ improvement: Improvement }>(`/properties/${id}/improvements`, { method: "POST", body: JSON.stringify(values) });
    setImprovements((current) => (editing ? current.map((item) => (item.id === editing.id ? result.improvement : item)) : [...current, result.improvement]));
    setSelected(result.improvement.id);
    closeForm();
  });
  const removeImprovement = (item: Improvement) => run(async () => {
    await api<void>(`/improvements/${item.id}?version=${item.version}`, { method: "DELETE" });
    setImprovements((current) => current.filter((other) => other.id !== item.id));
    setSelected("");
    closeForm();
  });
  function select(item: Improvement) {
    setTab("improvements"); setSelected(item.id);
    setFloor(Math.min(item.floor_index, layout!.floors.length - 1));
    setFocus({ spot: item, nonce: Date.now() });
  }
  function chooseRoom(next: string) {
    setRoomID(next);
    const index = layout!.floors.findIndex((item) => item.rooms.some((candidate) => candidate.id === next));
    if (index < 0) return;
    setFloor(index);
    if (mode === "walk") setFocus({ room: layout!.floors[index].rooms.find((item) => item.id === next), nonce: Date.now() });
  }

  return <><AppHeader organization={account.user.organization} /><main className="app-main tour-page">
    <Link className="back-link" href={`/propiedades/${id}`}>← {account.property.name}</Link>
    <div className="tour-heading"><h1>Recorrido y mejoras</h1>{layout.approximate ? <p>Las medidas son aproximadas. Corrígelas en la pestaña Plano.</p> : null}</div>
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    <div className="tour-layout">
      <section className="tour-stage" aria-label="Vista 3D">
        <TourStage layout={layout} improvements={improvements} selected={selected} draft={draft} placing={placing} mode={mode} floor={floor} roof={roof && !placing} focus={focus}
          onPickSpot={(spot) => { setDraft(spot); setPlacing(false); setTab("improvements"); }}
          onPickImprovement={(pin) => { setSelected(pin); setTab("improvements"); }}
          onRoomChange={(next) => { setHere(next); if (next) setRoomID(next.id); }} />
        <div className="tour-toolbar">
          <div className="tour-switch" role="group" aria-label="Tipo de vista"><button type="button" aria-pressed={mode === "model"} onClick={() => setMode("model")}>Maqueta</button><button type="button" aria-pressed={mode === "walk"} onClick={() => { if (mode !== "walk") setFloor(0); setMode("walk"); }}>Recorrer</button></div>
          {mode === "model" && floor === layout.floors.length - 1 ? <div className="tour-switch"><button type="button" aria-pressed={roof} onClick={() => setRoof(!roof)}>Techo</button></div> : null}
          {layout.floors.length > 1 ? <div className="tour-switch" role="group" aria-label="Piso">{layout.floors.map((item, index) => <button key={index} type="button" aria-pressed={index === floor} onClick={() => setFloor(index)}>{item.name}</button>)}</div> : null}
        </div>
        <div className="tour-footer">
          {placing ? <p role="status">Toca el muro, piso o mueble donde va la mejora.</p> : mode === "walk" ? <p>{here ? <strong>{here.name}</strong> : null} Arrastra para mirar y toca el piso para caminar.</p> : <p>Arrastra para girar y usa dos dedos o la rueda para acercar.</p>}
          {placing ? <button className="secondary-button" type="button" onClick={() => setPlacing(false)}>Cancelar</button>
            : <button className="primary-button" type="button" onClick={() => { closeForm(); setSelected(""); setTab("improvements"); setPlacing(true); }}>Agregar mejora</button>}
        </div>
      </section>
      <section className="tour-panel" aria-label="Detalle">
        <div className="tour-tabs" role="group" aria-label="Secciones del recorrido">{(Object.keys(tabs) as Tab[]).map((item) => <button key={item} type="button" aria-pressed={tab === item} onClick={() => setTab(item)}>{tabs[item]}</button>)}</div>
        {tab === "improvements" ? (draft || editing
          ? <ImprovementForm key={editing?.id ?? "new"} layout={layout} spot={draft ?? editing!} improvement={editing ?? undefined} saving={saving}
            onSave={saveImprovement} onCancel={closeForm} onMove={() => setPlacing(true)} onDelete={() => editing && removeImprovement(editing)} />
          : <ImprovementList layout={layout} improvements={improvements} selected={selected} onSelect={select} onEdit={setEditing} />) : null}
        {tab === "photos" ? <PhotoPanel propertyID={id} layout={layout} room={room} documents={documents} blocked={dirty} onRoom={chooseRoom}
          onPhotos={(photos) => saveLayout({ ...saved.layout, photos }, saved.version)} onUploaded={(document) => setDocuments((current) => [document, ...current])} /> : null}
        {tab === "plan" ? <PlanEditor layout={layout} floorIndex={floor} roomID={roomID} dirty={dirty} saving={saving} onRoom={chooseRoom} onChange={setLayout}
          onSave={() => saveLayout(layout, saved.version)} onDiscard={() => { setFloor(Math.min(floor, saved.layout.floors.length - 1)); setLayout(saved.layout); }} /> : null}
      </section>
    </div>
  </main></>;
}
