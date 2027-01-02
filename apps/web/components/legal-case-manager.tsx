"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { APIError, api } from "@/lib/api";
import type { LegalCaseLink } from "@/lib/types";

function linkState(link: LegalCaseLink): { label: string; active: boolean } {
  if (link.status === "revoked") return { label: "Revocado", active: false };
  if (new Date(link.expires_at).getTime() <= Date.now()) return { label: "Vencido", active: false };
  return { label: "Activo", active: true };
}

export function LegalCaseManager({ propertyID }: { propertyID: string }) {
  const [links, setLinks] = useState<LegalCaseLink[]>([]);
  const [newURL, setNewURL] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);

  const refresh = useCallback(async () => {
    const result = await api<{ links: LegalCaseLink[] }>(`/properties/${propertyID}/legal-case-links`);
    setLinks(result.links);
  }, [propertyID]);

  useEffect(() => {
    refresh().catch((caught) => setError(caught instanceof Error ? caught.message : "No fue posible consultar los accesos legales."));
  }, [refresh]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true); setError(""); setMessage(""); setNewURL("");
    try {
      const result = await api<{ link: LegalCaseLink }>(`/properties/${propertyID}/legal-case-links`, {
        method: "POST",
        body: JSON.stringify({
          lawyer_name: String(data.get("lawyer_name") ?? "").trim(),
          lawyer_email: String(data.get("lawyer_email") ?? "").trim(),
          expires_days: Number(data.get("expires_days") ?? 14),
        }),
      });
      setLinks((current) => [result.link, ...current]);
      setNewURL(result.link.url ?? "");
      setMessage("Acceso creado. Copia el enlace ahora: el secreto no volverá a mostrarse.");
      form.reset();
    } catch (caught) {
      setError(caught instanceof APIError ? caught.message : "No fue posible crear el acceso legal.");
    } finally { setWorking(false); }
  }

  async function revoke(link: LegalCaseLink) {
    if (!window.confirm(`¿Revocar inmediatamente el acceso de ${link.lawyer_name}?`)) return;
    setError(""); setMessage("");
    try {
      await api(`/properties/${propertyID}/legal-case-links/${link.id}/revoke`, { method: "POST", body: "{}" });
      await refresh();
      setMessage("El enlace quedó revocado y ya no permite abrir ni descargar documentos.");
    } catch (caught) {
      setError(caught instanceof APIError ? caught.message : "No fue posible revocar el acceso.");
    }
  }

  async function copyURL() {
    await navigator.clipboard.writeText(newURL);
    setMessage("Enlace copiado. Envíalo directamente al abogado por un canal seguro.");
  }

  return <section className="content-section legal-case-admin" id="acceso-abogado">
    <div className="section-heading"><div><p className="eyebrow">Expediente legal</p><h2>Acceso de solo lectura para abogados</h2></div><span className="status-badge">Auditado</span></div>
    <p className="section-intro">Cada profesional recibe un enlace secreto e independiente para revisar contratos, postulaciones, pagos de corredora, cuotas, conversaciones, incidentes y documentos. Puedes fijar su vencimiento y revocarlo en cualquier momento.</p>
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    {message ? <p className="form-success" role="status">{message}</p> : null}
    {newURL ? <div className="one-time-key legal-link-once"><strong>Enlace secreto recién creado</strong><div className="copy-row"><input aria-label="Enlace secreto para el abogado" readOnly value={newURL} /><button className="secondary-button" onClick={copyURL} type="button">Copiar</button></div><small>No se puede recuperar después. Si se pierde, revócalo y crea otro.</small></div> : null}
    <form className="legal-access-form" onSubmit={create}>
      <label>Nombre del abogado o estudio<input name="lawyer_name" placeholder="Ej. Abogada María Pérez" minLength={2} maxLength={160} required /></label>
      <label>Correo (opcional)<input name="lawyer_email" placeholder="abogada@estudio.cl" type="email" /></label>
      <label>Vigencia<select name="expires_days" defaultValue="14"><option value="3">3 días</option><option value="7">7 días</option><option value="14">14 días</option><option value="30">30 días</option><option value="60">60 días</option><option value="90">90 días</option></select></label>
      <button className="primary-button" disabled={working} type="submit">{working ? "Creando…" : "Crear enlace legal"}</button>
    </form>
    <div className="legal-access-list">
      <h3>Accesos emitidos</h3>
      {links.length ? <ul>{links.map((link) => { const state = linkState(link); return <li key={link.id}>
        <div><strong>{link.lawyer_name}</strong><small>{link.lawyer_email || "Sin correo registrado"} · clave {link.token_prefix}…</small><small>Vence {new Date(link.expires_at).toLocaleString("es-CL")} · {link.access_count} {link.access_count === 1 ? "visita" : "visitas"}{link.last_accessed_at ? ` · última ${new Date(link.last_accessed_at).toLocaleString("es-CL")}` : ""}</small></div>
        <div className="legal-access-actions"><span className={`status-badge ${state.active ? "is-active" : ""}`}>{state.label}</span>{state.active ? <button className="secondary-button" onClick={() => void revoke(link)} type="button">Revocar</button> : null}</div>
        {link.access_events.length ? <details><summary>Actividad reciente</summary><ol>{link.access_events.map((event) => <li key={event.id}><span>{event.event_type === "case_viewed" ? "Expediente consultado" : `Documento descargado: ${event.document_name}`}</span><time dateTime={event.occurred_at}>{new Date(event.occurred_at).toLocaleString("es-CL")}</time></li>)}</ol></details> : null}
      </li>; })}</ul> : <p className="empty-state">Aún no has entregado acceso a ningún abogado.</p>}
    </div>
  </section>;
}
