// Núcleo compartido por el servidor MCP y el CLI: cliente HTTP, catálogo de operaciones y validación.
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";

export const version = "0.4.0";

let connection;
function getConnection() {
  connection ??= {
    baseURL: requiredEnv("CONTROL_PROPIEDADES_API_URL").replace(/\/$/, ""),
    token: requiredEnv("CONTROL_PROPIEDADES_API_TOKEN"),
  };
  return connection;
}

export function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Falta la variable ${name}`);
  return value;
}

export async function api(path, { method = "GET", body } = {}) {
  const { baseURL, token } = getConnection();
  const response = await fetch(`${baseURL}/api/v1/agent${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.message ?? `Control Propiedades respondió HTTP ${response.status}`;
    if (payload?.error?.code === "agent_scope_required") {
      throw new Error(`${message} Las credenciales creadas antes de la versión 0.3.0 no incluyen contratos: genera una nueva en el portal, sección Agente MCP.`);
    }
    throw new Error(message);
  }
  return payload;
}

const mimeTypes = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

async function uploadLocalFile(propertyID, filePath, { displayName, documentType, tags, incidentID = "" }) {
  const absolutePath = resolve(filePath);
  const fileInfo = await stat(absolutePath);
  if (!fileInfo.isFile()) throw new Error("La ruta indicada no corresponde a un archivo.");
  const mimeType = mimeTypes[extname(absolutePath).toLowerCase()];
  if (!mimeType) throw new Error("Formato no permitido. Usa PDF, JPG, PNG o WEBP.");
  const contents = await readFile(absolutePath);
  const sha256 = createHash("sha256").update(contents).digest("hex");
  const prepared = await api(`/properties/${propertyID}/document-uploads`, {
    method: "POST",
    body: {
      original_name: basename(absolutePath),
      display_name: displayName,
      document_type: documentType,
      mime_type: mimeType,
      size_bytes: fileInfo.size,
      sha256,
      tags,
      incident_id: incidentID,
    },
  });
  const upload = prepared.upload;
  let completion = {};
  if (upload.mode === "single") {
    const response = await fetch(upload.upload_url, { method: "PUT", headers: upload.headers ?? {}, body: contents });
    if (!response.ok) throw new Error(`El almacenamiento rechazó el archivo (HTTP ${response.status}).`);
  } else {
    const chunkSize = 5 * 1024 * 1024;
    const parts = [];
    for (const part of upload.parts ?? []) {
      const start = (part.part_number - 1) * chunkSize;
      const response = await fetch(part.upload_url, { method: "PUT", body: contents.subarray(start, Math.min(start + chunkSize, contents.length)) });
      if (!response.ok) throw new Error(`Falló la parte ${part.part_number} (HTTP ${response.status}).`);
      const etag = response.headers.get("etag");
      if (!etag) throw new Error(`El almacenamiento no devolvió ETag para la parte ${part.part_number}.`);
      parts.push({ part_number: part.part_number, etag });
    }
    completion = { parts };
  }
  const completed = await api(`/document-uploads/${upload.id}/complete`, { method: "POST", body: completion });
  return { document: completed.document, absolute_path: absolutePath, sha256 };
}

const uuidPattern = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";
const objectSchema = (properties = {}, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const uuid = { type: "string", pattern: uuidPattern };
const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Fecha AAAA-MM-DD" };
const period = { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$", description: "Período AAAA-MM" };
const money = { type: "integer", minimum: 1, description: "Monto en pesos chilenos, sin decimales" };
const paymentDay = { type: "integer", minimum: 1, maximum: 28, description: "Día límite de pago" };
const percent = { type: "number", minimum: 0, maximum: 100 };
const text = (maxLength, minLength) => ({ type: "string", ...(minLength ? { minLength } : {}), maxLength });
const confirm = { type: "boolean", const: true };

const installments = {
  type: "array", minItems: 1, maxItems: 12,
  description: "Cuotas de un acuerdo especial. Deben sumar la renta y exigen agreement_notes.",
  items: objectSchema({ due_day: paymentDay, expected_amount_minor: money }, ["due_day", "expected_amount_minor"]),
};
const leaseTerms = {
  rent_amount_minor: money,
  payment_day: paymentDay,
  ends_on: date,
  installments,
  agreement_notes: text(1000, 3),
  renewal_notice_days: { type: "integer", minimum: 0, maximum: 365 },
  renewal_review_days: { type: "integer", minimum: 0, maximum: 365 },
  vacate_notice_months: { type: "integer", minimum: 0, maximum: 24 },
  vacate_notice_days: { type: "integer", minimum: 0, maximum: 90 },
  adjustment_method: { type: "string", enum: ["none", "ipc"] },
  adjustment_frequency_months: { type: "integer", minimum: 1, maximum: 36 },
  next_adjustment_on: date,
  adjustment_effective_on: date,
};

const documentTypes = ["deed", "domain_registration", "valuation", "lease", "annex", "inventory", "insurance", "common_expense", "utility", "quote", "invoice", "warranty", "photo", "inspection", "certificate", "other"];

export const tools = [
  { name: "listar_propiedades", description: "Lista las propiedades accesibles para la organización.", inputSchema: objectSchema() },
  { name: "resumen_propiedad", description: "Obtiene la ficha, cobros recientes y tickets de una propiedad. No incluye archivos ni datos bancarios.", inputSchema: objectSchema({ property_id: { type: "string", pattern: uuidPattern } }, ["property_id"]) },
  { name: "listar_accionables", description: "Lista tareas pendientes de incidentes, incluyendo vencimiento, prioridad y si son visibles al arrendatario.", inputSchema: objectSchema({ property_id: { type: "string", pattern: uuidPattern } }, ["property_id"]) },
  { name: "agregar_actualizacion_incidente", description: "Agrega una actualización al expediente. Requiere confirm=true.", inputSchema: objectSchema({ incident_id: { type: "string", pattern: uuidPattern }, update_type: { type: "string", enum: ["note", "tenant_contact", "builder_claim", "insurance_claim", "inspection", "status_change"] }, content: { type: "string", minLength: 2, maxLength: 10000 }, occurred_at: { type: "string", format: "date-time" }, visible_to_tenant: { type: "boolean", default: false }, confirm: { type: "boolean", const: true } }, ["incident_id", "update_type", "content", "confirm"]) },
  { name: "actualizar_tarea_incidente", description: "Cambia el estado o visibilidad de una tarea. Requiere la versión obtenida al listar accionables y confirm=true.", inputSchema: objectSchema({ task_id: { type: "string", pattern: uuidPattern }, status: { type: "string", enum: ["pending", "completed", "cancelled"] }, version: { type: "integer", minimum: 1 }, visible_to_tenant: { type: "boolean" }, confirm: { type: "boolean", const: true } }, ["task_id", "status", "version", "confirm"]) },
  { name: "subir_comprobante_pago", description: "Sube un comprobante bancario local al almacenamiento privado y registra el abono contra un cobro. Requiere confirm=true. No confirma ni concilia el pago; lo deja pendiente de revisión.", inputSchema: objectSchema({ property_id: { type: "string", pattern: uuidPattern }, charge_id: { type: "string", pattern: uuidPattern }, file_path: { type: "string", minLength: 1 }, amount_minor: { type: "integer", minimum: 1 }, payment_date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, payment_method: { type: "string", enum: ["bank_transfer", "deposit", "cash", "other"], default: "bank_transfer" }, bank_reference: { type: "string", maxLength: 200 }, observations: { type: "string", maxLength: 2000 }, confirm: { type: "boolean", const: true } }, ["property_id", "charge_id", "file_path", "amount_minor", "payment_date", "confirm"]) },
  { name: "confirmar_pago", description: "Concilia un pago pendiente usando su versión actual. Si completa una renta, emite automáticamente el comprobante verificable. Requiere confirm=true.", inputSchema: objectSchema({ payment_id: { type: "string", pattern: uuidPattern }, version: { type: "integer", minimum: 1 }, confirm: { type: "boolean", const: true } }, ["payment_id", "version", "confirm"]) },
  { name: "subir_evidencia_incidente", description: "Sube una fotografía o PDF local al almacenamiento privado y lo vincula a un incidente existente. Conserva hash y archivo original; requiere confirm=true.", inputSchema: objectSchema({ property_id: { type: "string", pattern: uuidPattern }, incident_id: { type: "string", pattern: uuidPattern }, file_path: { type: "string", minLength: 1 }, display_name: { type: "string", minLength: 1, maxLength: 240 }, tags: { type: "array", items: { type: "string" }, maxItems: 20 }, confirm: { type: "boolean", const: true } }, ["property_id", "incident_id", "file_path", "display_name", "confirm"]) },
  { name: "verificar_conexion", description: "Comprueba la credencial: organización, usuario y permisos.", inputSchema: objectSchema() },
  { name: "listar_contratos", description: "Historial de contratos de una propiedad, primero el vigente: arrendatario, fechas, renta, deuda vencida registrada, pagos por conciliar y si su portal sigue abierto. Un mes que nunca se consultó no tiene cobro, así que la deuda registrada puede ser menor que la real.", inputSchema: objectSchema({ property_id: uuid }, ["property_id"]) },
  { name: "consultar_arriendo", description: "Estado del arriendo en un período: contrato vigente, cobros, pagos con su versión, alertas, mantenciones y comprobantes. Prepara los cobros automáticos del período y los dos meses siguientes.", inputSchema: objectSchema({ property_id: uuid, period }, ["property_id"]) },
  { name: "consultar_contratacion", description: "Postulantes y borradores de contrato de una propiedad. Incluye datos personales: muestra sólo lo que el usuario necesite.", inputSchema: objectSchema({ property_id: uuid }, ["property_id"]) },
  { name: "cerrar_contrato", description: "Cierra el contrato vigente. Es definitivo: anula los arriendos automáticos sin pagos de los meses posteriores al cierre y revoca el portal del arrendatario. El mes de cierre sigue cobrándose completo. Requiere confirm=true.", inputSchema: objectSchema({ lease_id: uuid, ended_on: date, reason: text(1000, 3), status: { type: "string", enum: ["ended", "terminated"], default: "ended", description: "ended: terminó normalmente; terminated: fue rescindido" }, confirm }, ["lease_id", "ended_on", "reason", "confirm"]) },
  { name: "crear_contrato", description: "Registra un nuevo arrendatario y su contrato vigente. Falla si la propiedad ya tiene uno: ciérralo antes. Requiere confirm=true.", inputSchema: objectSchema({ property_id: uuid, tenant_name: text(200, 2), tenant_identifier: { ...text(40, 3), description: "RUT; sus últimos cuatro dígitos antes del verificador abren el portal del arrendatario" }, tenant_email: text(320), tenant_phone: text(40), starts_on: date, ...leaseTerms, special_terms: text(5000), confirm }, ["property_id", "tenant_name", "starts_on", "rent_amount_minor", "payment_day", "confirm"]) },
  { name: "corregir_contrato", description: "Enmienda las condiciones del contrato vigente desde una fecha; lo que no indiques se conserva. No cambia al arrendatario ni períodos con pagos. Requiere confirm=true.", inputSchema: objectSchema({ property_id: uuid, effective_on: date, reason: text(1000, 3), ...leaseTerms, confirm }, ["property_id", "effective_on", "reason", "confirm"]) },
  { name: "crear_postulante", description: "Registra a un interesado para preparar su contrato. Requiere confirm=true.", inputSchema: objectSchema({ property_id: uuid, full_name: text(200, 2), identifier: { ...text(40, 3), description: "RUT chileno válido" }, nationality: text(100), marital_status: text(100), profession: text(200), current_address: text(300), email: text(320), phone: text(40), employer: text(200), monthly_income_minor: { type: "integer", minimum: 0 }, authorized_occupants: text(2000), notes: text(2000), confirm }, ["property_id", "full_name", "identifier", "confirm"]) },
  { name: "crear_borrador_contrato", description: "Genera un borrador de contrato (PDF y DOCX) para un postulante. Requiere revisión jurídica en el portal antes de firmar. Requiere confirm=true.", inputSchema: objectSchema({ application_id: uuid, landlord_name: text(200, 2), landlord_identifier: text(40, 3), landlord_nationality: text(100), landlord_marital_status: text(100), landlord_profession: text(200), landlord_address: text(300), landlord_email: text(320), starts_on: date, ends_on: date, rent_amount_minor: money, payment_day: paymentDay, deposit_months: { type: "integer", minimum: 1, maximum: 3, default: 1 }, adjustment_frequency_months: { type: "integer", minimum: 1, maximum: 36, default: 12 }, notice_days: { type: "integer", minimum: 30, maximum: 365, default: 60 }, additional_guarantee: { type: "string", enum: ["none", "co_debtor", "insurance"], default: "none" }, additional_guarantee_text: text(2000), utilities_responsibility: text(2000), special_terms: text(5000), confirm }, ["application_id", "landlord_name", "landlord_identifier", "starts_on", "ends_on", "rent_amount_minor", "payment_day", "confirm"]) },
  { name: "crear_portal_arrendatario", description: "Crea un enlace y una clave nuevos para el arrendatario vigente y revoca el enlace anterior. La clave se muestra una sola vez. Requiere confirm=true.", inputSchema: objectSchema({ property_id: uuid, confirm }, ["property_id", "confirm"]) },
  { name: "crear_cobro", description: "Agrega un cobro al contrato vigente, por ejemplo luz o agua. El arriendo mensual se genera solo. Requiere confirm=true.", inputSchema: objectSchema({ property_id: uuid, period, charge_type: { type: "string", enum: ["electricity", "water", "trash", "common_expense", "adjustment", "other", "rent"] }, concept: text(200, 2), due_date: date, amount_minor: money, notes: text(2000), confirm }, ["property_id", "period", "charge_type", "due_date", "amount_minor", "confirm"]) },
  { name: "agregar_observacion", description: "Deja una observación en el arriendo vigente. Requiere confirm=true.", inputSchema: objectSchema({ property_id: uuid, category: { type: "string", enum: ["payment", "tenant_report", "property", "service", "general"], default: "general" }, content: text(2000, 2), confirm }, ["property_id", "content", "confirm"]) },
  { name: "consultar_corredora", description: "Condiciones de la corredora por contrato y honorarios que el propietario le debe o ya le pagó. Se calculan sobre rentas conciliadas.", inputSchema: objectSchema({ property_id: uuid }, ["property_id"]) },
  { name: "guardar_corredora", description: "Registra o reemplaza las condiciones de la corredora para el contrato vigente. Cambiar los porcentajes recalcula los honorarios pendientes. Requiere confirm=true.", inputSchema: objectSchema({ property_id: uuid, broker_name: text(200, 2), broker_email: text(320), brokerage_percent: { ...percent, description: "Porcentaje de la primera renta, por única vez" }, administration_percent: { ...percent, description: "Porcentaje de cada renta recibida" }, contract_signed: { type: "boolean", default: false, description: "Si el contrato de administración está firmado" }, notes: text(2000), confirm }, ["property_id", "broker_name", "brokerage_percent", "administration_percent", "confirm"]) },
  { name: "pagar_corredora", description: "Registra que el propietario ya pagó un honorario a la corredora. No transfiere dinero. Requiere confirm=true.", inputSchema: objectSchema({ mandate_id: uuid, fee_type: { type: "string", enum: ["brokerage", "administration"] }, period, amount_minor: money, paid_on: date, reference: text(200), confirm }, ["mandate_id", "fee_type", "period", "amount_minor", "paid_on", "confirm"]) },
  { name: "subir_documento", description: "Sube un PDF o imagen local al archivo privado de la propiedad, por ejemplo el contrato firmado (lease) o el inventario (inventory). Queda por revisar en el portal. Requiere confirm=true.", inputSchema: objectSchema({ property_id: uuid, file_path: text(4096, 1), display_name: text(240, 1), document_type: { type: "string", enum: documentTypes }, tags: { type: "array", items: { type: "string" }, maxItems: 10 }, confirm }, ["property_id", "file_path", "display_name", "document_type", "confirm"]) },
];

const readOnly = new Set(["listar_propiedades", "resumen_propiedad", "listar_accionables", "verificar_conexion", "listar_contratos", "consultar_contratacion", "consultar_corredora"]);
const destructive = new Set(["cerrar_contrato", "crear_portal_arrendatario"]);
for (const tool of tools) {
  tool.annotations = { readOnlyHint: readOnly.has(tool.name), destructiveHint: destructive.has(tool.name) };
}

// Valida el subconjunto de JSON Schema que usa este catálogo y aplica los valores por defecto.
function validate(schema, value, name = "") {
  const fail = reason => { throw new Error(name ? `${name}: ${reason}` : reason); };
  if (schema.type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value)) fail("debe ser un objeto.");
    if (schema.properties.confirm && value.confirm !== true) fail("La escritura requiere confirm=true después de la autorización explícita del usuario.");
    const unknown = Object.keys(value).filter(key => !Object.hasOwn(schema.properties, key));
    if (unknown.length) fail(`Datos no reconocidos: ${unknown.join(", ")}.`);
    const missing = schema.required.filter(key => value[key] === undefined);
    if (missing.length) fail(`Faltan datos: ${missing.join(", ")}.`);
    const output = {};
    for (const [key, child] of Object.entries(schema.properties)) {
      if (value[key] !== undefined) output[key] = validate(child, value[key], name ? `${name}.${key}` : key);
      else if (child.default !== undefined) output[key] = child.default;
    }
    return output;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) fail("debe ser una lista.");
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) fail("cantidad de elementos no permitida.");
    return value.map((item, index) => validate(schema.items, item, `${name}[${index}]`));
  }
  if (schema.type === "integer" || schema.type === "number") {
    if (schema.type === "integer" ? !Number.isSafeInteger(value) : !Number.isFinite(value)) fail(schema.type === "integer" ? "debe ser un número entero." : "debe ser un número.");
    if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) fail("está fuera del rango permitido.");
  } else if (typeof value !== schema.type) fail(`debe ser de tipo ${schema.type}.`);
  if (schema.type === "string") {
    if (value.trim().length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity)) fail("tiene un largo no permitido.");
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) fail("no tiene el formato esperado.");
  }
  if (schema.enum && !schema.enum.includes(value)) fail(`debe ser uno de: ${schema.enum.join(", ")}.`);
  if (schema.const !== undefined && value !== schema.const) fail(`debe ser ${schema.const}.`);
  return value;
}

const post = (path, body) => api(path, { method: "POST", body });
const patch = (path, body) => api(path, { method: "PATCH", body });

const handlers = {
  verificar_conexion: () => api("/session"),
  listar_propiedades: () => api("/properties"),
  resumen_propiedad: ({ property_id }) => api(`/properties/${property_id}/overview`),
  listar_accionables: ({ property_id }) => api(`/properties/${property_id}/open-actions`),
  listar_contratos: ({ property_id }) => api(`/properties/${property_id}/leases`),
  consultar_arriendo: ({ property_id, period: month }) => api(`/properties/${property_id}/rental-ledger${month ? `?period=${month}` : ""}`),
  consultar_contratacion: ({ property_id }) => api(`/properties/${property_id}/lease-contract-workflow`),
  cerrar_contrato: ({ lease_id, ...body }) => patch(`/leases/${lease_id}/end`, body),
  crear_contrato: ({ property_id, ...body }) => post(`/properties/${property_id}/lease`, body),
  corregir_contrato: amendLease,
  crear_postulante: ({ property_id, ...body }) => post(`/properties/${property_id}/tenant-applications`, body),
  crear_borrador_contrato: ({ application_id, ...body }) => post(`/tenant-applications/${application_id}/contract-drafts`, body),
  crear_portal_arrendatario: ({ property_id, ...body }) => post(`/properties/${property_id}/tenant-portal`, body),
  consultar_corredora: ({ property_id }) => api(`/properties/${property_id}/broker-mandates`),
  guardar_corredora: ({ property_id, ...body }) => api(`/properties/${property_id}/broker-mandates`, { method: "PUT", body }),
  pagar_corredora: ({ mandate_id, ...body }) => post(`/broker-mandates/${mandate_id}/payments`, body),
  crear_cobro: ({ property_id, ...body }) => post(`/properties/${property_id}/charges`, body),
  agregar_observacion: ({ property_id, ...body }) => post(`/properties/${property_id}/observations`, body),
  agregar_actualizacion_incidente: ({ incident_id, ...body }) => post(`/incidents/${incident_id}/updates`, body),
  actualizar_tarea_incidente: ({ task_id, ...body }) => patch(`/incident-tasks/${task_id}`, body),
  confirmar_pago: ({ payment_id, version: paymentVersion }) => post(`/payments/${payment_id}/confirm`, { version: paymentVersion }),
  async subir_documento({ property_id, file_path, display_name, document_type, tags = [] }) {
    const uploaded = await uploadLocalFile(property_id, file_path, { displayName: display_name.trim(), documentType: document_type, tags });
    return { status: "uploaded", document: uploaded.document, sha256: uploaded.sha256, note: "El archivo quedó en almacenamiento privado, pendiente de revisión en el portal." };
  },
  async subir_comprobante_pago({ property_id, charge_id, file_path, amount_minor, payment_date, payment_method, bank_reference = "", observations = "" }) {
    const uploaded = await uploadLocalFile(property_id, file_path, { displayName: `Comprobante de pago ${payment_date}`, documentType: "bank_receipt", tags: ["pago", "carga-hermes"] });
    const registered = await post(`/properties/${property_id}/payments/from-document`, { charge_id, amount_minor, payment_date, payment_method, bank_reference, observations, document_id: uploaded.document.id, confirm: true });
    return { status: "uploaded_pending_reconciliation", document: uploaded.document, payment: registered.payment, sha256: uploaded.sha256, note: "El archivo quedó preservado y el pago permanece pendiente de conciliación administrativa." };
  },
  async subir_evidencia_incidente({ property_id, incident_id, file_path, display_name, tags = [] }) {
    const uploaded = await uploadLocalFile(property_id, file_path, { displayName: display_name.trim(), documentType: extname(file_path).toLowerCase() === ".pdf" ? "inspection" : "photo", tags: ["incidente", "evidencia", "carga-hermes", ...tags], incidentID: incident_id });
    return { status: "uploaded_and_linked", document: uploaded.document, incident_id, sha256: uploaded.sha256, note: "El original quedó preservado en almacenamiento privado y vinculado al expediente." };
  },
};

// La API exige las condiciones completas: parte del contrato vigente y cambia sólo lo indicado.
async function amendLease({ property_id, ...changes }) {
  const { lease } = await api(`/properties/${property_id}/rental-ledger`);
  if (!lease) throw new Error("La propiedad no tiene un contrato vigente.");
  const terms = {
    version: lease.version,
    ends_on: lease.ends_on,
    rent_amount_minor: lease.rent_amount_minor,
    payment_day: lease.payment_day,
    agreement_notes: lease.agreement_notes,
    renewal_notice_days: lease.renewal_notice_days,
    renewal_review_days: lease.renewal_review_days,
    vacate_notice_months: lease.vacate_notice_months,
    vacate_notice_days: lease.vacate_notice_days,
    adjustment_method: lease.adjustment_method,
    adjustment_frequency_months: lease.adjustment_frequency_months,
    next_adjustment_on: lease.next_adjustment_on,
    adjustment_effective_on: lease.adjustment_effective_on,
    ...changes,
  };
  if (changes.installments) {
    terms.schedule_kind = "special_agreement";
  } else if (lease.schedule_kind === "special_agreement") {
    if (terms.rent_amount_minor !== lease.rent_amount_minor) throw new Error("El contrato tiene un acuerdo especial de cuotas: indica también las cuotas nuevas.");
    terms.schedule_kind = "special_agreement";
    terms.installments = lease.installments.map(({ due_day, expected_amount_minor }) => ({ due_day, expected_amount_minor }));
  } else {
    terms.schedule_kind = "contractual";
    terms.agreement_notes = "";
    terms.installments = [{ due_day: terms.payment_day, expected_amount_minor: terms.rent_amount_minor }];
  }
  return patch(`/leases/${lease.id}/terms`, terms);
}

export function findTool(name) {
  const tool = tools.find(item => item.name === name);
  if (!tool) throw Object.assign(new Error(`Herramienta desconocida: ${name}`), { code: -32602 });
  return tool;
}

export async function callTool(name, args = {}) {
  const tool = findTool(name);
  return handlers[name](validate(tool.inputSchema, args));
}
