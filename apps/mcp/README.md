# CLI y MCP de Control Propiedades

Dos formas de administrar los arriendos fuera del portal, con el mismo catálogo de operaciones (`src/control-propiedades-core.mjs`):

- `control-propiedades`: comando de terminal.
- `control-propiedades-mcp`: servidor MCP local por `stdio`, para Claude, Hermes u otro agente.

Ambos consumen sólo los endpoints de agente de la API con una credencial revocable y de alcance limitado. Toda escritura exige confirmación y queda en la auditoría.

## Instalación

1. En el portal, abre **Agente MCP** y genera una credencial. Dura seis meses y se muestra una sola vez.
2. Guárdala en `~/.config/control-propiedades/agent.env`:

   ```dotenv
   CONTROL_PROPIEDADES_API_URL=https://control-propiedades-api.vercel.app
   CONTROL_PROPIEDADES_API_TOKEN=cp_CREDENCIAL_GENERADA_EN_EL_PORTAL
   ```

3. Instala y comprueba la conexión (requiere Node 20.9 o superior):

   ```bash
   curl -fsSL https://control-propiedades-web.vercel.app/downloads/install-control-propiedades-mcp.sh | sh
   ~/.local/bin/control-propiedades estado
   ```

Las credenciales creadas antes de la versión 0.3.0 no pueden administrar contratos: genera una nueva.

## Cambio de arrendatario desde la terminal

```bash
control-propiedades contratos          # deuda registrada y pagos por conciliar del contrato actual
control-propiedades contrato cerrar --fecha 2027-01-31 --motivo "Término del contrato"
control-propiedades contrato crear --datos nuevo-contrato.json
control-propiedades documento subir --archivo contrato.pdf --nombre "Contrato firmado" --tipo contrato
control-propiedades portal crear       # enlace y clave para el nuevo arrendatario
```

`nuevo-contrato.json` evita dejar datos personales en el historial de la terminal. No lo guardes en este repositorio, que es público.

```json
{
  "tenant_name": "Nombre Apellido",
  "tenant_identifier": "11.111.111-1",
  "starts_on": "2027-02-01",
  "ends_on": "2028-01-31",
  "rent_amount_minor": 450000,
  "payment_day": 5
}
```

Cada escritura muestra los datos y pregunta antes de guardar. `control-propiedades ayuda` lista los comandos, y `--ayuda` explica uno.

Cerrar un contrato es definitivo: anula los arriendos automáticos sin pagos de los meses posteriores y revoca el portal del arrendatario. El mes de cierre sigue cobrándose completo; si corresponde prorratearlo, regístralo aparte.

## Honorarios de la corredora

```bash
control-propiedades corredora guardar --nombre "Nombre Corredora" --corretaje 50 --administracion 5
control-propiedades corredora                 # qué se debe por cada renta conciliada
control-propiedades corredora pagar --tipo administracion --periodo 2027-02 --fecha 2027-02-08
```

`corredora pagar` sólo deja constancia de un pago ya hecho; no transfiere dinero. Sin `--monto`, anota todo lo pendiente.

## MCP

```bash
claude mcp add control-propiedades -- ~/.local/bin/control-propiedades-mcp
hermes mcp add control-propiedades --command ~/.local/bin/control-propiedades-mcp
```

Las herramientas de escritura requieren `confirm=true`, que el agente sólo debe enviar después de mostrar los datos exactos y recibir autorización. Un comprobante cargado con `subir_comprobante_pago` queda por conciliar; `confirmar_pago` lo concilia con una segunda confirmación y, si completa la renta, la API emite el comprobante verificable. La revisión jurídica y la formalización de un borrador de contrato se hacen sólo en el portal.

## Desarrollo

```bash
npm run build:mcp                                     # verifica y copia los archivos al portal
npm test --workspace=@control-propiedades/mcp
```

La API necesita las migraciones hasta `00018_broker_mandates.sql` antes de desplegarse.
