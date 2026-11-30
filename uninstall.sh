#!/usr/bin/env sh
set -eu

DEST="${HOME}/.gemini/config/plugins/quota-auto-resume"

if [ -d "${DEST}" ]; then
  rm -rf "${DEST}"
  echo "Uninstalled Auto-Resume plugin from ${DEST}"
else
  echo "Plugin directory not found: ${DEST}"
fi
echo "User settings preserved in ${HOME}/.gemini/config/quota-auto-resume"
