"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

type BrokerFee = { fee_type: "brokerage" | "administration"; period: string; received_minor: number; amount_minor: number; paid_minor: number; pending_minor: number };
type BrokerMandate = { id: string; tenant_name: string; broker_name: string; broker_email: string; brokerage_percent: number; administration_percent: number; contract_signed: boolean; notes: string; fees: BrokerFee[] };

const money = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });
const feeLabels = { brokerage: "Corretaje, por única vez", administration: "Administración mensual" };

export function BrokerFees({ propertyID }: { propertyID: string }) {
  const [mandates, setMandates] = useState<BrokerMandate[] | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [working, setWorking] = useState(false);

  const load = useCallback(() => api<{ mandates: BrokerMandate[] }>(`/properties/${propertyID}/broker-mandates`)
    .then((data) => setMandates(data.mandates))
    .catch((caught) => setError(caught instanceof Error ? caught.message : "No fue posible consultar a la corredora.")), [propertyID]);
  useEffect(() => { void load(); }, [load]);

  async function send(path: string, method: string, body: unknown) {
    setWorking(true); setError("");
    try { await api(path, { method, body: JSON.stringify(body) }); await load(); return true; }
    catch (caught) { setError(caught instanceof Error ? caught.message : "No fue posible guardar."); return false; }
    finally { setWorking(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (await send(`/properties/${propertyID}/broker-mandates`, "PUT", {
      broker_name: data.get("broker_name"), broker_email: data.get("broker_email"), notes: data.get("notes"),
      brokerage_percent: Number(data.get("brokerage_percent")), administration_percent: Number(data.get("administration_percent")),
      contract_signed: data.get("contract_signed") === "on",
    })) setEditing(false);
  }

  function pay(event: FormEvent<HTMLFormElement>, mandate: BrokerMandate, fee: BrokerFee) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void send(`/broker-mandates/${mandate.id}/payments`, "POST", { fee_type: fee.fee_type, period: fee.period, amount_minor: fee.pending_minor, paid_on: data.get("paid_on"), reference: data.get("reference") });
  }

  if (!mandates) return error ? <p className="form-error" role="alert">{error}</p> : null;
  const current = mandates[0];
  return <section className="content-section" id="honorarios">
    <div className="section-heading"><div><p className="eyebrow">Administración</p><h2>Honorarios de la corredora</h2></div><button className="secondary-button" onClick={() => setEditing(!editing)} type="button">{editing ? "Cancelar" : current ? "Editar condiciones" : "Registrar corredora"}</button></div>
    <p className="section-intro">Se calculan sobre las rentas ya conciliadas. Si cambias los porcentajes, se recalcula lo que todavía no has pagado.</p>
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    {editing ? <div className="rental-card"><h3>Condiciones para el contrato vigente</h3><form className="rental-form" onSubmit={save}>
      <label>Nombre<input name="broker_name" defaultValue={current?.broker_name} minLength={2} maxLength={200} required /></label>
      <label>Correo<input name="broker_email" type="email" defaultValue={current?.broker_email} /></label>
      <label>Corretaje (% de la primera renta)<input name="brokerage_percent" type="number" min="0" max="100" step="0.01" defaultValue={current?.brokerage_percent} required /></label>
      <label>Administración (% de cada renta)<input name="administration_percent" type="number" min="0" max="100" step="0.01" defaultValue={current?.administration_percent} required /></label>
      <label className="full-field">Notas<input name="notes" maxLength={2000} defaultValue={current?.notes} /></label>
      <label className="full-field checkbox-field"><input name="contract_signed" type="checkbox" defaultChecked={current?.contract_signed} /> El contrato de administración está firmado</label>
      <button className="primary-button" disabled={working} type="submit">Guardar</button>
    </form></div> : null}
    {mandates.length ? mandates.map((mandate) => <div className="rental-card ledger-list" key={mandate.id}>
      <h3>{mandate.broker_name}</h3>
      <p>Arriendo de {mandate.tenant_name} · {mandate.brokerage_percent}% de la primera renta y {mandate.administration_percent}% mensual{mandate.contract_signed ? "" : " · condiciones provisorias, sin contrato firmado"}</p>
      {mandate.fees.length ? mandate.fees.map((fee) => <article key={`${fee.fee_type}-${fee.period}`}>
        <div><strong>{feeLabels[fee.fee_type]} · {fee.period}</strong><span>{money.format(fee.amount_minor)} sobre {money.format(fee.received_minor)} recibidos</span></div>
        {fee.pending_minor > 0 ? <form className="compact-form" onSubmit={(event) => pay(event, mandate, fee)}>
          <label>Fecha de pago<input name="paid_on" type="date" required /></label>
          <label>Referencia<input name="reference" maxLength={200} placeholder="Boleta o transferencia" /></label>
          <button className="secondary-button full-field" disabled={working} type="submit">Registrar pago de {money.format(fee.pending_minor)}</button>
        </form> : <strong>Pagado</strong>}
      </article>) : <p>Todavía no se debe nada: no hay rentas conciliadas de este contrato.</p>}
    </div>) : editing ? null : <p className="empty-state">No hay una corredora registrada.</p>}
  </section>;
}
