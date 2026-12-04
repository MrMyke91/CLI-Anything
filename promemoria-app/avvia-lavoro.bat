@echo off
REM Avvia lo scadenzario "Lavoro" sul PC dell'ufficio.
REM Prima del primo avvio copia qui accanto il file vapid_private.pem
REM del PC di casa (serve perche' le notifiche arrivino alla stessa app).
cd /d "%~dp0"
python server.py --file "%USERPROFILE%\Documents\Scadenzario Lavoro\note.json" --name Lavoro --areas "Clienti,Fornitori,Amministrazione,Riunioni,Scadenze fiscali" --push-key "%~dp0vapid_private.pem"
pause
