#!/usr/bin/env node

import { createInterface } from "node:readline";
import { callTool, findTool, requiredEnv, tools, version } from "./control-propiedades-core.mjs";

requiredEnv("CONTROL_PROPIEDADES_API_URL");
requiredEnv("CONTROL_PROPIEDADES_API_TOKEN");

const instructions = "Consulta primero propiedades, contratos y accionables. Los montos están en CLP. Nunca interpretes un abono parcial como descuento o condonación. Toda escritura requiere confirmación explícita del usuario sobre los datos exactos. Para cambiar de arrendatario: revisa deudas y pagos pendientes con listar_contratos, cierra el contrato vigente, registra el nuevo, sube el contrato firmado y crea un portal nuevo.";

// Un fallo de la operación es un resultado con isError, para que el agente lo lea y pueda corregir.
async function runTool(name, args) {
  findTool(name);
  try {
    const value = await callTool(name, args);
    return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], structuredContent: value };
  } catch (error) {
    return { content: [{ type: "text", text: error instanceof Error ? error.message : "Error interno" }], isError: true };
  }
}

function send(message) { process.stdout.write(`${JSON.stringify(message)}\n`); }
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (!line.trim()) continue;
  let request;
  try { request = JSON.parse(line); } catch { continue; }
  if (request.id === undefined) continue;
  try {
    let response;
    if (request.method === "initialize") response = { protocolVersion: request.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "control-propiedades", version }, instructions };
    else if (request.method === "ping") response = {};
    else if (request.method === "tools/list") response = { tools };
    else if (request.method === "tools/call") response = await runTool(request.params?.name, request.params?.arguments ?? {});
    else throw Object.assign(new Error(`Método no disponible: ${request.method}`), { code: -32601 });
    send({ jsonrpc: "2.0", id: request.id, result: response });
  } catch (error) {
    send({ jsonrpc: "2.0", id: request.id, error: { code: error.code ?? -32603, message: error instanceof Error ? error.message : "Error interno" } });
  }
}
