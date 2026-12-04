#!/bin/sh
# Avvia Promemoria su macOS/Linux. Modifica il percorso del file se vuoi.
cd "$(dirname "$0")"
exec python3 server.py --file "$HOME/Documenti/Promemoria/note.json" --name Personale "$@"
