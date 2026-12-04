@echo off
REM Avvia Promemoria su Windows. Modifica il percorso del file se vuoi.
cd /d "%~dp0"
python server.py --file "%USERPROFILE%\Documents\Promemoria\note.json" --name Personale
pause
