"use client";

import { useEffect, useMemo, useState } from "react";
import { APIError, api, formatBytes } from "@/lib/api";
import type { LegalCaseData } from "@/lib/types";

const money = (value: number) => new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 }).format(value);
const date = (value: string) => value ? new Date(value.includes("T") ? value : `${value}T12:00:00`).toLocaleDateString("es-CL") : "—";
const dateTime = (value: string) => new Date(value.includes("T") ? value : value.replace(" ", "T")).toLocaleString("es-CL");

const statusLabels: Record<string, string> = {
  active: "Vigente", ending: "En término", ended: "Finalizado", terminated: "Terminado",
  pending: "Pendiente", partially_paid: "Pago parcial", paid: "Pagado", overdue: "Vencido", disputed: "Disputado", cancelled: "Anulado",
  reconciled: "Conciliado", pending_reconciliation: "Por conciliar", received: "Recibido", rejected: "Rechazado", reversed: "Revertido",
  open: "Abierto", in_progress: "En curso", resolved: "Resuelto", closed: "Cerrado",
  draft: "Borrador", under_review: "En revisión", approved: "Aprobada", contracted: "Contratada", archived: "Archivada",
  uploaded: "Cargado", pending_review: "Por revisar", verified: "Verificado",
};

type TimelineItem = { id: string; occurredAt: string; kind: string; title: string; detail: string };

function buildTimeline(data: LegalCaseData): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const lease of data.leases) {
    items.push({ id: `lease-start-${lease.id}`, occurredAt: lease.starts_on, kind: "Contrato", title: `Inicio de arriendo con ${lease.tenant_name}`, detail: `${money(lease.rent_amount_minor)} mensuales · ${lease.schedule_kind === "special_agreement" ? "acuerdo especial de cuotas" : "pago contractual"}` });
    if (lease.ends_on) items.push({ id: `lease-end-${lease.id}`, occurredAt: lease.ends_on, kind: "Contrato", title: "Fecha de término registrada", detail: statusLabels[lease.status] ?? lease.status });
  }
  for (const application of data.applications) items.push({ id: `application-${application.id}`, occurredAt: application.created_at, kind: "Postulación", title: `Antecedentes de ${application.full_name}`, detail: `${statusLabels[application.status] ?? application.status}${application.commercial_report_provenance_confirmed ? " · informe comercial respaldado" : ""}` });
  for (const payment of data.payments) items.push({ id: `payment-${payment.id}`, occurredAt: payment.payment_date, kind: "Pago", title: `${money(payment.amount_minor)} recibidos`, detail: `${statusLabels[payment.status] ?? payment.status} · cuota ${payment.installment_number || "sin asignar"}${payment.timing_status === "late" ? " · fuera de plazo" : ""}${payment.observations ? ` · ${payment.observations}` : ""}` });
  for (const incident of data.incidents) {
    items.push({ id: `incident-${incident.id}`, occurredAt: incident.event_date, kind: "Incidente", title: `${incident.reference} · ${incident.title}`, detail: `${statusLabels[incident.status] ?? incident.status} · habitabilidad: ${incident.habitability === "uninhabitable" ? "inhabitable" : incident.habitability === "partially_affected" ? "parcialmente afectada" : "no afectada"}` });
    for (const update of incident.updates) items.push({ id: `update-${update.id}`, occurredAt: update.occurred_at, kind: update.update_type === "tenant_contact" ? "Conversación" : "Gestión", title: incident.title, detail: update.content });
  }
  for (const observation of data.observations) items.push({ id: `observation-${observation.id}`, occurredAt: observation.observed_at, kind: "Registro", title: observation.category, detail: observation.content });
  for (const document of data.documents) items.push({
    id: `document-${document.id}`,
    occurredAt: document.document_date || document.created_at,
    kind: document.tags.includes("corredora") ? "Corredora" : "Documento",
    title: document.display_name,
    detail: `${document.document_type} · ${statusLabels[document.status] ?? document.status}${document.tags.length ? ` · ${document.tags.join(", ")}` : ""}`,
  });
  return items.toSorted((left, right) => new Date(right.occurredAt).getTime() - new Date(left.occurredAt).getTime());
}

export function LegalCaseView({ token }: { token: string }) {
  const [data, setData] = useState<LegalCaseData | null>(null);
  const [error, setError] = useState("");
  const [downloadingID, setDownloadingID] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const timeline = useMemo(() => data ? buildTimeline(data) : [], [data]);

  useEffect(() => {
    api<LegalCaseData>(`/public/legal-cases/${encodeURIComponent(token)}/view`, { method: "POST", body: "{}" })
      .then(setData)
      .catch((caught) => setError(caught instanceof APIError ? caught.message : "No fue posible abrir el expediente legal."));
  }, [token]);

  async function downloadDocument(document: LegalCaseData["documents"][number]) {
    setDownloadingID(document.id); setDownloadError("");
    try {
      const response = await fetch(`/api/v1/public/legal-cases/${encodeURIComponent(token)}/documents/${document.id}/download`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error?.message ?? "No fue posible descargar el documento.");
      }
      const blobURL = URL.createObjectURL(await response.blob());
      const anchor = window.document.createElement("a");
      anchor.href = blobURL; anchor.download = document.original_name; anchor.click();
      URL.revokeObjectURL(blobURL);
    } catch (caught) {
      setDownloadError(caught instanceof Error ? caught.message : "No fue posible descargar el documento.");
    } finally { setDownloadingID(""); }
  }

  if (!data) return <main className="public-portal-shell legal-case-loading"><section className="portal-login-card"><p className="eyebrow">Expediente legal privado</p><h1>{error ? "Acceso no disponible" : "Verificando acceso…"}</h1><p>{error || "Estamos preparando la cronología y validando la vigencia del enlace."}</p>{error ? <small>Solicita al propietario un enlace nuevo. Los accesos vencidos o revocados no pueden reactivarse.</small> : null}</section></main>;

  const activeLease = data.leases.find((lease) => ["active", "ending"].includes(lease.status)) ?? data.leases[0];
  const totalCharged = data.charges.reduce((total, charge) => total + charge.original_amount_minor, 0);
  const totalPaid = data.payments.filter((payment) => payment.status === "reconciled").reduce((total, payment) => total + payment.amount_minor, 0);
  const totalBalance = data.charges.filter((charge) => !["cancelled"].includes(charge.status)).reduce((total, charge) => total + charge.balance_minor, 0);

  return <main className="legal-case-shell">
    <header className="legal-case-header"><div><p className="eyebrow">Acceso confidencial para asesoría jurídica</p><h1>{data.property.name}</h1><p>{data.property.address_line} · {data.property.commune}, {data.property.region}</p></div><div className="legal-share-meta"><strong>Acceso de {data.share.lawyer_name}</strong><span>Vence {new Date(data.share.expires_at).toLocaleString("es-CL")}</span><span>Generado {new Date(data.generated_at).toLocaleString("es-CL")}</span></div></header>
    <aside className="legal-confidentiality"><strong>Expediente de solo lectura y acceso auditado</strong><p>La visita y cada descarga quedan registradas. Este historial reúne antecedentes administrativos; corresponde al abogado evaluar su mérito, suficiencia y estrategia jurídica.</p></aside>

    <nav className="legal-case-nav" aria-label="Secciones del expediente"><a href="#resumen">Resumen</a><a href="#contrato">Contrato</a><a href="#pagos">Pagos</a><a href="#cronologia">Cronología</a><a href="#incidentes">Incidentes</a><a href="#documentos">Documentos</a></nav>

    <section className="legal-case-overview" id="resumen"><article><span>Documentos</span><strong>{data.documents.length}</strong><small>{data.documents.filter((document) => document.status === "verified").length} verificados</small></article><article><span>Cargos registrados</span><strong>{money(totalCharged)}</strong><small>Histórico del expediente</small></article><article><span>Pagos conciliados</span><strong>{money(totalPaid)}</strong><small>{data.payments.length} movimientos totales</small></article><article><span>Saldo registrado</span><strong>{money(totalBalance)}</strong><small>Validar antes de cualquier acción</small></article></section>

    <section className="legal-case-section" id="contrato"><div className="legal-section-heading"><div><p className="eyebrow">Relación contractual</p><h2>Contrato y modalidad de pago</h2></div><span>{data.leases.length} {data.leases.length === 1 ? "contrato" : "contratos"}</span></div>
      {activeLease ? <div className="legal-contract-card"><div><strong>{activeLease.tenant_name}</strong><p>{date(activeLease.starts_on)} — {activeLease.ends_on ? date(activeLease.ends_on) : "sin término registrado"}</p><span className="status-badge">{statusLabels[activeLease.status] ?? activeLease.status}</span></div><dl><div><dt>Renta</dt><dd>{money(activeLease.rent_amount_minor)}</dd></div><div><dt>Modalidad</dt><dd>{activeLease.schedule_kind === "special_agreement" ? "Acuerdo especial" : "Contractual"}</dd></div><div><dt>Aviso de restitución</dt><dd>{activeLease.vacate_notice_months} meses y {activeLease.vacate_notice_days} días</dd></div></dl>{activeLease.installments.length ? <div className="legal-installments"><h3>Cuotas pactadas</h3>{activeLease.installments.map((installment) => <span key={installment.installment_number}>Cuota {installment.installment_number}: {money(installment.expected_amount_minor)} · día {installment.due_day}</span>)}</div> : null}{activeLease.agreement_notes ? <blockquote>{activeLease.agreement_notes}</blockquote> : null}{activeLease.special_terms ? <p className="muted-copy">Términos especiales: {activeLease.special_terms}</p> : null}</div> : <p className="empty-state">No hay contrato registrado.</p>}
      {data.applications.length ? <div className="legal-applications"><h3>Antecedentes previos de postulación</h3>{data.applications.map((application) => <article key={application.id}><strong>{application.full_name}</strong><span>{statusLabels[application.status] ?? application.status} · {date(application.created_at)}</span><p>{application.commercial_report_provenance_confirmed ? "Informe comercial con procedencia respaldada." : "Sin confirmación de procedencia del informe comercial."}{application.notes ? ` ${application.notes}` : ""}</p></article>)}</div> : null}
    </section>

    <section className="legal-case-section" id="pagos"><div className="legal-section-heading"><div><p className="eyebrow">Rentas y servicios</p><h2>Cargos, cuotas y pagos</h2></div><span>{data.charges.length} cargos · {data.payments.length} pagos</span></div>
      <div className="legal-table-wrap"><table><thead><tr><th>Período</th><th>Concepto</th><th>Vencimiento</th><th>Cobrado</th><th>Saldo</th><th>Estado</th></tr></thead><tbody>{data.charges.map((charge) => <tr key={charge.id}><td>{charge.period}</td><td>{charge.concept}</td><td>{date(charge.due_date)}</td><td>{money(charge.original_amount_minor)}</td><td>{money(charge.balance_minor)}</td><td>{statusLabels[charge.status] ?? charge.status}</td></tr>)}</tbody></table></div>
      <h3>Movimientos recibidos</h3><div className="legal-table-wrap"><table><thead><tr><th>Fecha</th><th>Monto</th><th>Cuota</th><th>Fecha pactada</th><th>Estado</th><th>Referencia</th></tr></thead><tbody>{data.payments.map((payment) => <tr key={payment.id}><td>{date(payment.payment_date)}</td><td>{money(payment.amount_minor)}</td><td>{payment.installment_number || "—"}</td><td>{date(payment.planned_due_date)}</td><td>{statusLabels[payment.status] ?? payment.status}{payment.timing_status === "late" ? " · tardío" : ""}</td><td>{payment.bank_reference || "—"}</td></tr>)}</tbody></table></div>
    </section>

    <section className="legal-case-section" id="cronologia"><div className="legal-section-heading"><div><p className="eyebrow">Secuencia probatoria</p><h2>Cronología consolidada</h2></div><span>{timeline.length} hitos</span></div><ol className="legal-timeline">{timeline.map((item) => <li key={item.id}><time dateTime={item.occurredAt}>{dateTime(item.occurredAt)}</time><div><span>{item.kind}</span><strong>{item.title}</strong><p>{item.detail}</p></div></li>)}</ol></section>

    <section className="legal-case-section" id="incidentes"><div className="legal-section-heading"><div><p className="eyebrow">Propiedad y comunicaciones</p><h2>Incidentes, gestiones y conversaciones</h2></div><span>{data.incidents.length} casos</span></div>{data.incidents.map((incident) => <article className="legal-incident-card" key={incident.id}><header><div><small>{incident.reference} · {date(incident.event_date)}</small><h3>{incident.title}</h3></div><span className="status-badge">{statusLabels[incident.status] ?? incident.status}</span></header><p>{incident.summary}</p><dl><div><dt>Habitabilidad registrada</dt><dd>{incident.habitability === "uninhabitable" ? "Inhabitable" : incident.habitability === "partially_affected" ? "Parcialmente afectada" : "No afectada"}</dd></div><div><dt>Evidencias vinculadas</dt><dd>{incident.documents.length}</dd></div></dl>{incident.updates.length ? <details><summary>Ver {incident.updates.length} comunicaciones y gestiones</summary><ol>{incident.updates.map((update) => <li key={update.id}><time>{dateTime(update.occurred_at)}</time><span>{update.update_type}</span><p>{update.content}</p></li>)}</ol></details> : null}</article>)}</section>

    <section className="legal-case-section" id="documentos"><div className="legal-section-heading"><div><p className="eyebrow">Archivo íntegro</p><h2>Documentos y evidencia</h2></div><span>{data.documents.length} archivos</span></div>{downloadError ? <p className="form-error" role="alert">{downloadError}</p> : null}<ul className="legal-document-list">{data.documents.map((document) => <li key={document.id}><div><span className="document-kind">{document.document_type}</span><strong>{document.display_name}</strong><small>{document.document_date ? date(document.document_date) : date(document.created_at)} · {formatBytes(document.size_bytes)} · {statusLabels[document.status] ?? document.status}</small><code title={`SHA-256: ${document.sha256}`}>SHA-256 {document.sha256.slice(0, 16)}…</code></div><button className="secondary-button" disabled={downloadingID === document.id} onClick={() => void downloadDocument(document)} type="button">{downloadingID === document.id ? "Descargando…" : "Descargar"}</button></li>)}</ul></section>
    <footer className="legal-case-footer">Control Propiedades · Enlace individual, temporal y revocable · No reenviar</footer>
  </main>;
}
