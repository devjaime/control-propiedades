#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { callTool, findTool, version } from "./control-propiedades-core.mjs";

const spanish = {
  status: { active: "vigente", ending: "por terminar", ended: "terminado", terminated: "rescindido", draft: "borrador", archived: "archivado", pending: "pendiente", under_review: "en revisión", approved: "aprobado", contracted: "contratado", reviewed: "revisado", approved_for_signature: "aprobado para firma", signed_notarized: "firmado", superseded: "reemplazado", partially_paid: "pago parcial", paid: "pagado", overdue: "vencido", disputed: "en disputa", pending_reconciliation: "por conciliar", reconciled: "conciliado", rejected: "rechazado", reversed: "reversado", duplicate: "duplicado", open: "abierto", in_progress: "en curso", resolved: "resuelto", closed: "cerrado" },
  chargeType: { luz: "electricity", agua: "water", basura: "trash", "gastos-comunes": "common_expense", ajuste: "adjustment", otro: "other", arriendo: "rent" },
  method: { transferencia: "bank_transfer", deposito: "deposit", efectivo: "cash", otro: "other" },
  endKind: { termino: "ended", rescision: "terminated" },
  category: { pago: "payment", reporte: "tenant_report", propiedad: "property", servicio: "service", general: "general" },
  documentType: { contrato: "lease", anexo: "annex", inventario: "inventory", inspeccion: "inspection", foto: "photo", servicio: "utility", "gastos-comunes": "common_expense", seguro: "insurance", cotizacion: "quote", factura: "invoice", garantia: "warranty", escritura: "deed", certificado: "certificate", otro: "other" },
  guarantee: { ninguna: "none", codeudor: "co_debtor", seguro: "insurance" },
  updateType: { nota: "note", contacto: "tenant_contact", constructora: "builder_claim", seguro: "insurance_claim", inspeccion: "inspection", estado: "status_change" },
  feeType: { corretaje: "brokerage", administracion: "administration" },
  taskStatus: { pendiente: "pending", completada: "completed", cancelada: "cancelled" },
  adjustment: { ninguno: "none", ipc: "ipc" },
};

const leaseTerms = {
  renta: "rent_amount_minor", "dia-pago": "payment_day", termino: "ends_on", "acuerdo": "agreement_notes",
  reajuste: ["adjustment_method", spanish.adjustment], "reajuste-meses": "adjustment_frequency_months",
  "proximo-reajuste": "next_adjustment_on", "reajuste-desde": "adjustment_effective_on",
  "aviso-renovacion": "renewal_notice_days", "revision-renovacion": "renewal_review_days",
  "restitucion-meses": "vacate_notice_months", "restitucion-dias": "vacate_notice_days",
};

// Cada comando traduce opciones en español a los datos de una operación del núcleo.
const commands = {
  "estado": { tool: "verificar_conexion", help: "Comprueba la conexión y los permisos de la credencial", show: showSession },
  "propiedades": { tool: "listar_propiedades", help: "Lista las propiedades", show: showProperties },
  "resumen": { tool: "resumen_propiedad", help: "Ficha, cobros recientes e incidentes", show: showOverview },
  "contratos": { tool: "listar_contratos", help: "Contratos de la propiedad, con deuda y pagos por conciliar", show: showLeases },
  "arriendo": { tool: "consultar_arriendo", help: "Cobros y pagos de un mes", flags: { periodo: "period" }, show: showLedger },
  "corredora": { tool: "consultar_corredora", help: "Condiciones de la corredora y honorarios por pagar", show: showBroker },
  "contratacion": { tool: "consultar_contratacion", help: "Postulantes y borradores de contrato", show: showWorkflow },
  "tareas": { tool: "listar_accionables", help: "Tareas pendientes de incidentes", show: showActions },
  "contrato cerrar": { tool: "cerrar_contrato", help: "Cierra el contrato vigente", flags: { fecha: "ended_on", motivo: "reason", tipo: ["status", spanish.endKind] }, prepare: prepareClose, done: value => `Contrato cerrado. Arriendos futuros anulados: ${value.cancelled_charges}. El portal del arrendatario quedó revocado.` },
  "contrato crear": { tool: "crear_contrato", help: "Registra al nuevo arrendatario y su contrato", flags: { nombre: "tenant_name", rut: "tenant_identifier", correo: "tenant_email", telefono: "tenant_phone", inicio: "starts_on", ...leaseTerms, condiciones: "special_terms" }, done: value => `Contrato vigente desde ${value.lease.starts_on}: ${value.lease.tenant_name}, ${money(value.lease.rent_amount_minor)}. Siguiente paso: control-propiedades portal crear` },
  "contrato corregir": { tool: "corregir_contrato", help: "Cambia condiciones del contrato vigente desde una fecha", flags: { desde: "effective_on", motivo: "reason", ...leaseTerms }, done: value => `Contrato corregido desde ${value.effective_on}.` },
  "contrato borrador": { tool: "crear_borrador_contrato", help: "Genera PDF y DOCX para un postulante", flags: { postulante: "application_id", arrendador: "landlord_name", "arrendador-rut": "landlord_identifier", "arrendador-domicilio": "landlord_address", "arrendador-correo": "landlord_email", inicio: "starts_on", termino: "ends_on", renta: "rent_amount_minor", "dia-pago": "payment_day", "garantia-meses": "deposit_months", "reajuste-meses": "adjustment_frequency_months", "aviso-dias": "notice_days", garantia: ["additional_guarantee", spanish.guarantee], "garantia-detalle": "additional_guarantee_text", servicios: "utilities_responsibility", condiciones: "special_terms" }, done: value => `Borrador v${value.draft.draft_version} creado. Revísalo en el portal, sección Contratación.` },
  "postulante crear": { tool: "crear_postulante", help: "Registra a un interesado", flags: { nombre: "full_name", rut: "identifier", correo: "email", telefono: "phone", domicilio: "current_address", profesion: "profession", "estado-civil": "marital_status", nacionalidad: "nationality", empleador: "employer", ingresos: "monthly_income_minor", ocupantes: "authorized_occupants", notas: "notes" }, done: value => `Postulante registrado: ${value.application.id}` },
  "portal crear": { tool: "crear_portal_arrendatario", help: "Crea enlace y clave nuevos para el arrendatario", done: value => `Enlace: ${value.link.url}\nClave (se muestra una sola vez): ${value.link.access_key}` },
  "corredora guardar": { tool: "guardar_corredora", help: "Registra o cambia las condiciones de la corredora", flags: { nombre: "broker_name", correo: "broker_email", corretaje: "brokerage_percent", administracion: "administration_percent", firmado: "contract_signed", notas: "notes" }, done: () => "Condiciones de la corredora guardadas." },
  "corredora pagar": { tool: "pagar_corredora", help: "Anota un honorario que ya pagaste a la corredora", flags: { tipo: ["fee_type", spanish.feeType], periodo: "period", fecha: "paid_on", monto: "amount_minor", referencia: "reference" }, prepare: prepareBrokerPayment, done: () => "Pago a la corredora registrado." },
  "cobro crear": { tool: "crear_cobro", help: "Agrega luz, agua u otro cobro", flags: { periodo: "period", tipo: ["charge_type", spanish.chargeType], concepto: "concept", vence: "due_date", monto: "amount_minor", notas: "notes" }, done: value => `Cobro creado: ${value.charge.concept}, ${money(value.charge.original_amount_minor)}.` },
  "pago subir": { tool: "subir_comprobante_pago", help: "Sube un comprobante y registra el abono", flags: { cobro: "charge_id", archivo: "file_path", monto: "amount_minor", fecha: "payment_date", medio: ["payment_method", spanish.method], referencia: "bank_reference", notas: "observations" }, done: value => `Pago registrado, por conciliar: ${value.payment.id}` },
  "pago confirmar": { tool: "confirmar_pago", help: "Concilia un pago revisado", flags: { pago: "payment_id" }, extra: { periodo: "Mes del cobro, si no es el actual" }, prepare: preparePayment, done: value => value.receipt ? `Pago conciliado. Comprobante ${value.receipt.folio} emitido.` : "Pago conciliado. El cobro todavía tiene saldo." },
  "observacion agregar": { tool: "agregar_observacion", help: "Deja una observación en el arriendo", flags: { categoria: ["category", spanish.category], texto: "content" }, done: () => "Observación guardada." },
  "documento subir": { tool: "subir_documento", help: "Archiva un PDF o imagen, como el contrato firmado", flags: { archivo: "file_path", nombre: "display_name", tipo: ["document_type", spanish.documentType] }, done: value => `Documento guardado: ${value.document.id}` },
  "incidente actualizar": { tool: "agregar_actualizacion_incidente", help: "Agrega una actualización a un incidente", flags: { incidente: "incident_id", tipo: ["update_type", spanish.updateType], texto: "content", visible: "visible_to_tenant" }, done: () => "Actualización guardada." },
  "incidente evidencia": { tool: "subir_evidencia_incidente", help: "Vincula una foto o PDF a un incidente", flags: { incidente: "incident_id", archivo: "file_path", nombre: "display_name" }, done: value => `Evidencia guardada: ${value.document.id}` },
  "tarea actualizar": { tool: "actualizar_tarea_incidente", help: "Cambia el estado de una tarea", flags: { tarea: "task_id", estado: ["status", spanish.taskStatus], version: "version", visible: "visible_to_tenant" }, done: () => "Tarea actualizada." },
};

const target = flag => Array.isArray(flag) ? flag[0] : flag;
const isWrite = command => "confirm" in findTool(command.tool).inputSchema.properties;
const usesProperty = command => "property_id" in findTool(command.tool).inputSchema.properties;

function money(value) { return `$${new Intl.NumberFormat("es-CL").format(value)}`; }
function label(value) { return spanish.status[value] ?? value; }

function table(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map(row => String(row[column] ?? "").length)));
  return rows.map(row => row.map((cell, column) => String(cell ?? "").padEnd(widths[column])).join("  ").trimEnd()).join("\n");
}
function list(header, items, toRow, empty) { return items.length ? table([header, ...items.map(toRow)]) : empty; }

function showSession(value) {
  const contracts = value.scopes.includes("lease:write") ? "sí" : "no, genera una credencial nueva en el portal (Agente MCP)";
  return `Conectado a ${value.organization} como ${value.user}.\nPuede administrar contratos: ${contracts}`;
}
function showProperties({ properties }) {
  return list(["NOMBRE", "COMUNA", "ESTADO", "ID"], properties, item => [item.name, item.commune, item.status, item.id], "No hay propiedades.");
}
function chargeTable(charges) {
  return list(["PERÍODO", "CONCEPTO", "VENCE", "MONTO", "SALDO", "ESTADO", "ID"], charges, item => [item.period, item.concept, item.due_date, money(item.original_amount_minor), money(item.balance_minor), label(item.status), item.id], "Sin cobros.");
}
function showOverview({ property, charges, incidents }) {
  return [`${property.name} · ${property.address_line}, ${property.commune}`, chargeTable(charges), list(["INCIDENTE", "TÍTULO", "ESTADO", "FECHA", "ID"], incidents, item => [item.reference, item.title, label(item.status), item.event_date, item.id], "Sin incidentes.")].join("\n\n");
}
function showLeases({ leases }) {
  return list(["ARRENDATARIO", "INICIO", "TÉRMINO", "RENTA", "ESTADO", "DEUDA REGISTRADA", "POR CONCILIAR", "PORTAL"], leases, item => [item.tenant_name, item.starts_on, item.ended_on || item.ends_on || "indefinido", money(item.rent_amount_minor), label(item.status), money(item.overdue_minor), item.pending_payments, item.tenant_portal_active ? "abierto" : "cerrado"], "La propiedad no tiene contratos.");
}
function showLedger({ period, lease, charges, payments, notifications }) {
  return [
    lease ? `${period} · ${lease.tenant_name} · ${money(lease.rent_amount_minor)}, hasta el día ${lease.payment_day}` : `${period} · Sin contrato vigente`,
    chargeTable(charges),
    list(["FECHA", "PAGA", "MONTO", "ESTADO", "ID"], payments, item => [item.payment_date, item.payer_name, money(item.amount_minor), label(item.status), item.id], "Sin pagos."),
    notifications.length ? `Alertas:\n${notifications.map(item => `- ${item.due_at.slice(0, 10)} ${item.title}`).join("\n")}` : "Sin alertas.",
  ].join("\n\n");
}
function showWorkflow({ applications, drafts }) {
  return [
    list(["POSTULANTE", "ESTADO", "CREADO", "ID"], applications, item => [item.full_name, label(item.status), item.created_at, item.id], "Sin postulantes."),
    list(["BORRADOR", "ESTADO", "CREADO", "ID"], drafts, item => [`v${item.draft_version}`, label(item.status), item.created_at, item.id], "Sin borradores."),
  ].join("\n\n");
}
function showBroker({ mandates }) {
  if (!mandates.length) return "No hay una corredora registrada.";
  return mandates.map(item => [
    `${item.broker_name} · arriendo de ${item.tenant_name}`,
    `${item.brokerage_percent}% de la primera renta y ${item.administration_percent}% de cada renta${item.contract_signed ? "" : " · condiciones provisorias, sin contrato firmado"}`,
    list(["PERÍODO", "HONORARIO", "MONTO", "PAGADO", "PENDIENTE"], item.fees, fee => [fee.period, Object.keys(spanish.feeType).find(key => spanish.feeType[key] === fee.fee_type), money(fee.amount_minor), money(fee.paid_minor), money(fee.pending_minor)], "Todavía no se debe nada: no hay rentas conciliadas de este contrato."),
  ].join("\n")).join("\n\n");
}
function showActions({ actions }) {
  return list(["INCIDENTE", "TAREA", "PRIORIDAD", "VENCE", "VERSIÓN", "ID"], actions, item => [item.reference, item.title, item.priority, item.due_on ?? "", item.version, item.task_id], "Sin tareas pendientes.");
}

async function prepareClose(args) {
  const { leases } = await callTool("listar_contratos", { property_id: args.property_id });
  const lease = leases.find(item => ["active", "ending"].includes(item.status));
  if (!lease) throw new Error("La propiedad no tiene un contrato vigente.");
  delete args.property_id;
  args.lease_id = lease.id;
  return [["arrendatario", lease.tenant_name], ["deuda vencida registrada", money(lease.overdue_minor)], ["pagos por conciliar", lease.pending_payments]];
}
async function prepareBrokerPayment(args) {
  const { mandates } = await callTool("consultar_corredora", { property_id: args.property_id });
  const matches = mandates.filter(item => item.fees.some(fee => fee.fee_type === args.fee_type && fee.period === args.period && fee.pending_minor > 0));
  if (matches.length !== 1) throw new Error("No hay un honorario pendiente de ese tipo y período. Revísalo con: control-propiedades corredora");
  delete args.property_id;
  args.mandate_id = matches[0].id;
  args.amount_minor ??= matches[0].fees.find(fee => fee.fee_type === args.fee_type && fee.period === args.period).pending_minor;
  return [["corredora", matches[0].broker_name]];
}
async function preparePayment(args, extra) {
  const { payments } = await callTool("consultar_arriendo", { property_id: args.property_id, ...(extra.periodo ? { period: extra.periodo } : {}) });
  const payment = payments.find(item => item.id === args.payment_id);
  if (!payment) throw new Error("No encontré ese pago en el mes consultado. Indica el mes del cobro con --periodo AAAA-MM.");
  delete args.property_id;
  args.version = payment.version;
  return [["paga", payment.payer_name], ["monto", money(payment.amount_minor)], ["fecha", payment.payment_date], ["estado", label(payment.status)]];
}

async function findProperty(name) {
  const { properties } = await callTool("listar_propiedades");
  const query = name?.toLowerCase();
  const exact = properties.filter(item => !query || item.id === name || item.name.toLowerCase() === query);
  const matches = exact.length ? exact : properties.filter(item => item.name.toLowerCase().includes(query));
  if (matches.length === 1) return matches[0];
  if (!properties.length) throw new Error("No hay propiedades registradas.");
  const names = (matches.length ? matches : properties).map(item => item.name).join(", ");
  throw new Error(`${matches.length ? "Indica una sola propiedad" : "No encontré esa propiedad. Elige una"} con --propiedad: ${names}`);
}

function parseValue(name, flag, schema, raw) {
  if (Array.isArray(flag)) {
    if (Object.hasOwn(flag[1], raw)) return flag[1][raw];
    throw new Error(`--${name} debe ser uno de: ${Object.keys(flag[1]).join(", ")}.`);
  }
  if (schema.type === "number") {
    if (!/^\d+([.,]\d+)?%?$/.test(raw)) throw new Error(`--${name} debe ser un porcentaje, por ejemplo 5 o 5,5.`);
    return Number(raw.replace("%", "").replace(",", "."));
  }
  if (schema.type !== "integer") return raw;
  // Acepta 450000, 450.000 y $450.000; rechaza lo que pueda leerse de dos maneras.
  if (!/^\$?(\d+|\d{1,3}(\.\d{3})+)$/.test(raw)) throw new Error(`--${name} debe ser un número entero, por ejemplo 450000 o 450.000.`);
  return Number(raw.replace(/[$.]/g, ""));
}

function loadConfig() {
  const file = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "control-propiedades", "agent.env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = line.match(/^\s*(?:export\s+)?(CONTROL_PROPIEDADES_\w+)\s*=\s*(.*?)\s*$/);
    if (match) process.env[match[1]] ??= match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}

function usage() {
  const width = Math.max(...Object.keys(commands).map(name => name.length));
  const lines = write => Object.entries(commands).filter(([, command]) => isWrite(command) === write).map(([name, command]) => `  ${name.padEnd(width)}  ${command.help}`);
  return [`control-propiedades ${version}`, "", "Consultar:", ...lines(false), "", "Registrar (muestra los datos y pide confirmación):", ...lines(true), "",
    "Opciones comunes:", "  --propiedad NOMBRE  Necesaria sólo si administras más de una", "  --datos ARCHIVO     Lee los datos desde un JSON, para no dejarlos en el historial", "  --json              Respuesta completa en JSON", "  --si                No pregunta antes de escribir", "", "Detalle de un comando: control-propiedades contrato crear --ayuda"].join("\n");
}
function commandUsage(name, command) {
  const schema = findTool(command.tool).inputSchema;
  const rows = Object.entries(command.flags ?? {}).map(([flag, key]) => {
    const property = schema.properties[target(key)];
    const detail = Array.isArray(key) ? Object.keys(key[1]).join(" | ") : property.description ?? "";
    return [`  --${flag}`, schema.required.includes(target(key)) ? "obligatorio" : "", detail];
  });
  for (const [flag, detail] of Object.entries(command.extra ?? {})) rows.push([`  --${flag}`, "", detail]);
  return [`control-propiedades ${name}: ${command.help}`, ...(rows.length ? ["", table(rows)] : [])].join("\n");
}

async function main(argv) {
  const words = [];
  while (argv.length && !argv[0].startsWith("-") && words.length < 2) words.push(argv.shift());
  if (words.length === 2 && !commands[words.join(" ")] && commands[words[0]]) argv.unshift(words.pop());
  const name = words.join(" ");
  if (!name && argv[0] === "--version") return console.log(version);
  if (!name || name === "ayuda") return console.log(usage());
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) throw new Error(`No conozco el comando "${name}". Escribe control-propiedades ayuda.`);

  const schema = findTool(command.tool).inputSchema;
  const flags = command.flags ?? {};
  const options = { propiedad: { type: "string" }, datos: { type: "string" }, json: { type: "boolean" }, si: { type: "boolean" }, ayuda: { type: "boolean", short: "h" } };
  for (const [flag, key] of Object.entries(flags)) options[flag] = { type: schema.properties[target(key)].type === "boolean" ? "boolean" : "string" };
  for (const flag of Object.keys(command.extra ?? {})) options[flag] = { type: "string" };
  let values;
  try { ({ values } = parseArgs({ args: argv, options })); } catch (error) {
    throw new Error(`Opción no válida. ${error.message}\n\n${commandUsage(name, command)}`);
  }
  if (values.ayuda) return console.log(commandUsage(name, command));

  loadConfig();
  const args = values.datos ? JSON.parse(readFileSync(values.datos, "utf8")) : {};
  for (const [flag, key] of Object.entries(flags)) {
    if (values[flag] === undefined) continue;
    args[target(key)] = typeof values[flag] === "boolean" ? values[flag] : parseValue(flag, key, schema.properties[target(key)], values[flag]);
  }
  const missing = Object.entries(flags).filter(([, key]) => schema.required.includes(target(key)) && args[target(key)] === undefined && !(command.prepare === prepareBrokerPayment && key === "amount_minor")).map(([flag]) => `--${flag}`);
  if (missing.length) throw new Error(`Faltan datos: ${missing.join(", ")}.\n\n${commandUsage(name, command)}`);

  const details = [];
  if (usesProperty(command) || command.prepare) {
    const property = await findProperty(values.propiedad ?? args.property_id);
    args.property_id = property.id;
    details.push(["propiedad", property.name]);
  }
  if (command.prepare) details.push(...await command.prepare(args, values));
  if (isWrite(command)) {
    const shown = Object.entries(args).filter(([key]) => !["property_id", "lease_id", "mandate_id", "version"].includes(key)).map(([key, value]) => {
      const entry = Object.entries(flags).find(([, item]) => target(item) === key);
      const friendly = Array.isArray(entry?.[1]) ? Object.entries(entry[1][1]).find(([, item]) => item === value)?.[0] : undefined;
      return [entry?.[0] ?? key, friendly ?? (/_minor$/.test(key) ? money(value) : typeof value === "object" ? JSON.stringify(value) : value)];
    });
    console.error(`${command.help}:\n${table([...details, ...shown].map(([key, value]) => [`  ${key}`, value]))}`);
    if (!values.si) await askConfirmation();
    args.confirm = true;
  }
  const value = await callTool(command.tool, args);
  console.log(values.json ? JSON.stringify(value, null, 2) : (command.show ?? command.done)(value));
}

async function askConfirmation() {
  if (!process.stdin.isTTY) throw new Error("No se escribió nada. Revisa los datos y repite el comando con --si.");
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await prompt.question("¿Confirmas? (s/N) ");
  prompt.close();
  if (!["s", "si", "sí"].includes(answer.trim().toLowerCase())) throw new Error("No se escribió nada.");
}

try { await main(process.argv.slice(2)); } catch (error) {
  console.error(error instanceof Error ? error.message : "Error interno");
  process.exitCode = 1;
}
