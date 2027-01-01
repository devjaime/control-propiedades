import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";

const propertyID = "11111111-1111-4111-8111-111111111111";
const leaseID = "22222222-2222-4222-8222-222222222222";
const lease = { id: leaseID, tenant_name: "Persona Prueba", status: "active", version: 3, ends_on: "", rent_amount_minor: 450000, payment_day: 5, schedule_kind: "contractual", agreement_notes: "", installments: [{ installment_number: 1, due_day: 5, expected_amount_minor: 450000 }], renewal_notice_days: 60, renewal_review_days: 45, vacate_notice_months: 1, vacate_notice_days: 0, adjustment_method: "none", adjustment_frequency_months: 0, next_adjustment_on: "", adjustment_effective_on: "", overdue_minor: 0, pending_payments: 0 };
const responses = {
  "GET /properties": { properties: [{ id: propertyID, name: "Casa Prueba", commune: "Coquimbo", status: "active" }] },
  [`GET /properties/${propertyID}/leases`]: { leases: [lease] },
  [`GET /properties/${propertyID}/rental-ledger`]: { lease },
  [`PATCH /leases/${leaseID}/end`]: { cancelled_charges: 2 },
  [`PATCH /leases/${leaseID}/terms`]: { effective_on: "2027-03-01" },
};
let server, env, requests;

before(async () => {
  server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const key = `${request.method} ${request.url.replace("/api/v1/agent", "")}`;
    requests.push({ key, body: body ? JSON.parse(body) : undefined });
    response.statusCode = responses[key] ? 200 : 403;
    response.end(JSON.stringify(responses[key] ?? { error: { code: "agent_scope_required", message: "El token no autoriza esta operación." } }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  env = { ...process.env, CONTROL_PROPIEDADES_API_URL: `http://127.0.0.1:${server.address().port}`, CONTROL_PROPIEDADES_API_TOKEN: "test-token" };
});
beforeEach(() => { requests = []; });
after(() => server.close());

function run(file, args, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { cwd: new URL("..", import.meta.url), env });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}
async function mcp(...messages) {
  const { code, stdout } = await run("src/index.js", [], messages.map((message, id) => `${JSON.stringify({ jsonrpc: "2.0", id, ...message })}\n`).join(""));
  assert.equal(code, 0);
  return stdout.trim().split("\n").map(line => JSON.parse(line));
}
const call = (name, args) => ({ method: "tools/call", params: { name, arguments: args } });
const writes = () => requests.filter(item => !item.key.startsWith("GET"));

test("publica las herramientas y exige confirmación en toda escritura", async () => {
  const [init, listed] = await mcp({ method: "initialize", params: { protocolVersion: "2025-06-18" } }, { method: "tools/list" });
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url)));
  assert.equal(init.result.serverInfo.version, version);
  const names = listed.result.tools.map(tool => tool.name);
  for (const name of ["subir_comprobante_pago", "confirmar_pago", "subir_evidencia_incidente", "cerrar_contrato", "crear_contrato"]) assert.ok(names.includes(name), name);
  for (const tool of listed.result.tools) {
    const isRead = /^(listar|consultar|resumen|verificar)_/.test(tool.name);
    assert.deepEqual(tool.inputSchema.properties.confirm, isRead ? undefined : { type: "boolean", const: true }, tool.name);
    assert.equal(tool.inputSchema.required.includes("confirm"), !isRead, tool.name);
  }
});

test("el MCP rechaza datos inválidos sin llamar a la API", async () => {
  const close = { lease_id: leaseID, ended_on: "2027-01-31", reason: "Cambio" };
  const results = await mcp(call("cerrar_contrato", close), call("cerrar_contrato", { ...close, confirm: true, ended_on: "31/01/2027" }), call("cerrar_contrato", { ...close, confirm: true, extra: 1 }), call("no_existe", {}));
  assert.match(results[0].result.content[0].text, /confirm=true/);
  for (const item of results.slice(0, 3)) assert.equal(item.result.isError, true);
  assert.equal(results[3].error.code, -32602);
  assert.equal(requests.length, 0);
});

test("corregir_contrato conserva las condiciones que no cambian", async () => {
  await mcp(call("corregir_contrato", { property_id: propertyID, effective_on: "2027-03-01", reason: "Reajuste", rent_amount_minor: 470000, confirm: true }));
  const { body } = writes()[0];
  assert.equal(body.version, 3);
  assert.equal(body.renewal_notice_days, 60);
  assert.deepEqual(body.installments, [{ due_day: 5, expected_amount_minor: 470000 }]);
});

test("una credencial antigua explica cómo obtener permisos", async () => {
  const [item] = await mcp(call("crear_portal_arrendatario", { property_id: propertyID, confirm: true }));
  assert.match(item.result.content[0].text, /genera una nueva/);
});

test("el CLI muestra los datos y no escribe sin confirmación", async () => {
  const args = ["contrato", "cerrar", "--fecha", "2027-01-31", "--motivo", "Cambio"];
  const unconfirmed = await run("src/cli.mjs", args);
  assert.equal(unconfirmed.code, 1);
  assert.match(unconfirmed.stderr, /Persona Prueba/);
  assert.equal(writes().length, 0);
  const confirmed = await run("src/cli.mjs", [...args, "--si"]);
  assert.equal(confirmed.code, 0, confirmed.stderr);
  assert.deepEqual(writes()[0].body, { ended_on: "2027-01-31", reason: "Cambio", status: "ended", confirm: true });
});

test("el CLI lee montos en formato chileno y rechaza los ambiguos", async () => {
  const args = renta => ["contrato", "corregir", "--desde", "2027-03-01", "--motivo", "Reajuste", "--renta", renta, "--si"];
  assert.equal((await run("src/cli.mjs", args("$470.000"))).code, 0);
  assert.equal(writes()[0].body.rent_amount_minor, 470000);
  for (const renta of ["470,000", "470.00", "4.7"]) assert.equal((await run("src/cli.mjs", args(renta))).code, 1, renta);
  assert.equal(writes().length, 1);
});

test("los archivos descargables del portal están al día", async () => {
  for (const [source, download] of [["index.js", "control-propiedades-mcp.mjs"], ["cli.mjs", "control-propiedades-cli.mjs"], ["control-propiedades-core.mjs", "control-propiedades-core.mjs"]]) {
    assert.equal(await readFile(new URL(`../src/${source}`, import.meta.url), "utf8"), await readFile(new URL(`../../web/public/downloads/${download}`, import.meta.url), "utf8"), download);
  }
});
