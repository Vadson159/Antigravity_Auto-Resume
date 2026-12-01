#!/usr/bin/env sh
set -eu

SRC="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
DEST="${HOME}/.gemini/config/plugins/quota-auto-resume"

echo "Installing Auto-Resume plugin to: ${DEST}"
mkdir -p "${DEST}"
touch "${DEST}/.update-in-progress"
trap 'rm -f "${DEST}/.update-in-progress"' EXIT

for item in plugin.json package.json hooks.json mcp_config.json README.md LICENSE assets scripts skills sidecars; do
  rm -rf "${DEST:?}/${item}"
  cp -R "${SRC}/${item}" "${DEST}/${item}"
done

chmod +x "${DEST}/scripts/quota-hook.mjs" "${DEST}/scripts/pre-invocation-hook.mjs" "${DEST}/scripts/mcp-server.mjs" "${DEST}/scripts/auto-resume-cli.mjs"
rm -f "${DEST}/.update-in-progress"

echo ""
echo "Installation complete!"
echo "Next steps in Antigravity:"
echo "  1. Open Customizations > Installed and make sure 'Auto-Resume' is enabled."
echo "  2. Enable the 'Auto-Resume' sidecar/extension in Antigravity."
echo "  3. (Optional, for the inline checkbox inside chat messages) launch Antigravity with:"
echo "     --remote-debugging-port=0 --remote-debugging-address=127.0.0.1"
