#!/bin/sh
set -eu

base_url="${CONTROL_PROPIEDADES_DOWNLOADS_URL:-https://control-propiedades-web.vercel.app/downloads}"
install_root="${XDG_DATA_HOME:-$HOME/.local/share}/control-propiedades"
config_root="${XDG_CONFIG_HOME:-$HOME/.config}/control-propiedades"
bin_root="$HOME/.local/bin"

mkdir -p "$install_root" "$config_root" "$bin_root"
chmod 700 "$config_root"

# Descarga todo antes de reemplazar, para no dejar una instalación a medias.
staging="$(mktemp -d)"
trap 'rm -rf "$staging"' EXIT
for file in control-propiedades-core.mjs control-propiedades-mcp.mjs control-propiedades-cli.mjs; do
  curl -fsSL "$base_url/$file" -o "$staging/$file"
done
cp "$staging/control-propiedades-core.mjs" "$install_root/control-propiedades-core.mjs"
cp "$staging/control-propiedades-mcp.mjs" "$install_root/server.mjs"
cp "$staging/control-propiedades-cli.mjs" "$install_root/cli.mjs"

launcher="$bin_root/control-propiedades-mcp"
printf '%s\n' '#!/bin/sh' 'set -eu' 'config_file="${XDG_CONFIG_HOME:-$HOME/.config}/control-propiedades/agent.env"' 'if [ ! -f "$config_file" ]; then echo "Falta $config_file" >&2; exit 1; fi' 'set -a' '. "$config_file"' 'set +a' 'exec node "${XDG_DATA_HOME:-$HOME/.local/share}/control-propiedades/server.mjs"' > "$launcher"
chmod 700 "$launcher"

cli="$bin_root/control-propiedades"
printf '%s\n' '#!/bin/sh' 'exec node "${XDG_DATA_HOME:-$HOME/.local/share}/control-propiedades/cli.mjs" "$@"' > "$cli"
chmod 700 "$cli"

echo "MCP instalado en $launcher"
echo "Terminal instalada en $cli"
echo "Guarda la credencial en $config_root/agent.env y comprueba la conexión con: $cli estado"
