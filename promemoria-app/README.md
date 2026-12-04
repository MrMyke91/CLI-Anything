# Promemoria: idee e scadenze dal telefono al PC

Con questa app appunti un'idea o una scadenza in pochi secondi dal telefono, in qualsiasi momento.
Ogni nota viene salvata **in un file sul PC**, divisa per **ambito** e **scadenza**.
I promemoria arrivano come **notifiche** sul telefono.

Un'unica app può essere collegata a **più scadenzari su PC diversi**: per esempio
🏠 **Personale** sul PC di casa e 💼 **Lavoro** sul PC dell'ufficio
(vedi [Più scadenzari](#più-scadenzari-casa--lavoro)).

```
                              ┌──HTTPS──▶  PC di casa:  server.py --name Personale  ──▶  note.json + note.md
 Telefono (app sulla Home) ───┤
   • cattura rapida           └──HTTPS──▶  PC ufficio:  server.py --name Lavoro     ──▶  note.json + note.md
   • funziona anche offline
   • notifiche da entrambi i PC
```

Ogni PC tiene **solo le proprie note** nel proprio file: le note di lavoro non finiscono sul PC di casa
e viceversa. L'app sul telefono le mostra insieme o separate.

## Cosa sa fare

- **Accesso rapido**: si installa sulla schermata Home come un'app vera.
  Su Android, tenendo premuta l'icona compaiono le scorciatoie **"Nuova idea"** e **"Nuova scadenza"**.
  Da qualsiasi app puoi anche usare **Condividi → Promemoria** per salvare un testo o un link.
- **Scrittura naturale**: scrivi `#lavoro domani alle 9 chiamare Marco` e l'app capisce da sola
  l'ambito (`Lavoro`) e la scadenza (domani alle 09:00).
  Riconosce: `oggi`, `stasera`, `domani`, `dopodomani`, `lunedì` (… `domenica`, anche `lunedì prossimo`),
  `15/12`, `entro il 16/12/2027`, `tra 2 ore`, `fra 3 giorni`, `alle 15`, `alle 15:30`.
  In alternativa usi i pulsanti (Stasera, Domani, Tra 1 settimana, Scegli…).
- **Promemoria**: all'ora della scadenza, 10 minuti prima, 1 ora prima, 1 giorno prima o a un orario
  scelto da te. Dalla notifica puoi toccare **Fatto** oppure **+1 ora** (posticipa).
- **Viste**: Scadenze (Scadute / Oggi / Domani / Prossimi 7 giorni / Più avanti), Ambiti, Idee (note senza scadenza), Fatte.
- **Offline**: se il PC è spento o non raggiungibile, le note restano sul telefono e partono appena
  il PC torna disponibile (il pallino in alto diventa grigio o arancione mentre ci sono modifiche in attesa).
- **Sul PC**: `note.json` contiene i dati, `note.md` è un riepilogo aggiornato automaticamente che puoi
  aprire con qualsiasi editor (o con Obsidian, Typora, ecc.).

## 1. Installazione sul PC

Ti serve Python 3.10 o più recente ([python.org](https://www.python.org/downloads/); su Windows spunta "Add to PATH").

```bash
# facoltativo ma consigliato: notifiche anche con l'app chiusa
pip install -r requirements.txt

# avvio (scegli tu dove tenere il file delle note)
python server.py --file "C:\Users\TUONOME\Documents\Promemoria\note.json"
```

Su Windows puoi fare doppio clic su `avvia.bat`; su macOS/Linux usa `./avvia.sh`.

All'avvio il server stampa un **token** (una sorta di password), per esempio:

```
Indirizzo locale : http://localhost:8765/?t=Oe_vFbcdl1PowL2hZUly69F9
```

Il token è salvato in `config.json`, nella stessa cartella delle note. Non condividerlo.

## 2. Collegare il telefono (HTTPS)

Telefoni e browser attivano notifiche e installazione solo se la pagina è in **HTTPS**.
Il modo più semplice per avere l'HTTPS, che funziona anche **fuori casa**, è **Tailscale** (gratuito):

1. Installa Tailscale sul PC e sul telefono ([tailscale.com/download](https://tailscale.com/download))
   ed entra con lo stesso account su entrambi.
2. Nella console di Tailscale attiva **MagicDNS** e **HTTPS Certificates** (DNS → HTTPS).
3. Sul PC, con `server.py` avviato:
   ```bash
   tailscale serve --bg 8765
   ```
   Il comando mostra un indirizzo del tipo `https://nome-pc.tuo-tailnet.ts.net`.
4. Sul telefono apri `https://nome-pc.tuo-tailnet.ts.net/?t=IL_TUO_TOKEN`.

> Senza Tailscale puoi usare `--cert` e `--key` con un certificato tuo (per esempio creato con `mkcert`
> e installato come attendibile sul telefono). È più complicato: Tailscale è la strada consigliata.

## 3. Installare l'app sulla schermata Home

- **Android (Chrome)**: menu ⋮ → **Installa app** (oppure "Aggiungi a schermata Home").
  Tieni premuta l'icona per le scorciatoie; puoi anche trascinarle sulla Home come icone separate.
- **iPhone (Safari, iOS 16.4 o più recente)**: tasto Condividi → **Aggiungi alla schermata Home**.
  Su iPhone le notifiche funzionano **solo** dopo aver aperto l'app dall'icona sulla Home.

Poi apri l'app → ⚙︎ → **Attiva notifiche** → **Invia notifica di prova**.

## Più scadenzari (casa + lavoro)

Ogni PC esegue il proprio `server.py` con il proprio file. Sul telefono resta **una sola app**:
mentre scrivi scegli dove salvare la nota (🏠 Personale / 💼 Lavoro), e nell'elenco puoi vedere
**Tutti** oppure un solo scadenzario.

### Sul PC di casa
Come descritto sopra:
```bash
python server.py --file "C:\Users\TUONOME\Documents\Promemoria\note.json" --name Personale
```
Da qui installi l'app sul telefono.

### Sul PC del lavoro
1. Copia la cartella del programma sul PC del lavoro e installa Python (e `pip install -r requirements.txt`).
2. **Copia il file `vapid_private.pem`** dalla cartella delle note del PC di casa
   (es. `Documents\Promemoria\vapid_private.pem`) nella cartella del programma sul PC del lavoro.
   Il telefono può ricevere notifiche push con una sola "chiave": entrambi i PC devono usare la stessa.
   Se non lo fai, l'app te lo segnala in ⚙︎ → Notifiche, e le notifiche del lavoro arrivano solo ad app aperta.
3. Avvia con `avvia-lavoro.bat` (modifica il percorso e gli ambiti se vuoi), oppure:
   ```bash
   python server.py --file "C:\Users\TUONOME\Documents\Scadenzario Lavoro\note.json" --name Lavoro --areas "Clienti,Fornitori,Amministrazione,Riunioni" --push-key vapid_private.pem
   ```
4. Rendilo raggiungibile in HTTPS come il PC di casa (Tailscale: installalo anche sul PC del lavoro con
   lo stesso account, poi `tailscale serve --bg 8765`). Essendo un altro PC avrà un indirizzo suo,
   es. `https://pc-lavoro.tuo-tailnet.ts.net`.

### Sul telefono
Apri l'app → ⚙︎ → **Aggiungi scadenzario** → incolla il collegamento stampato dal PC del lavoro,
nella forma `https://pc-lavoro.tuo-tailnet.ts.net/?t=TOKEN`. L'app verifica il collegamento, prende nome
e ambiti dal PC, e attiva le notifiche anche per quello.

**Buono a sapersi**
- Se un PC è spento, le note destinate a lui restano in coda sul telefono (il pallino diventa grigio)
  e partono appena si riaccende; l'altro scadenzario continua a funzionare normalmente.
- I promemoria di lavoro arrivano solo se il PC del lavoro è acceso all'ora del promemoria; altrimenti
  compaiono alla prossima apertura dell'app.
- Puoi **spostare** una nota da uno scadenzario all'altro: toccala → Scadenzario.
- Ogni scadenzario ha i propri ambiti (es. Lavoro: Clienti, Fornitori… ; Personale: Casa, Salute…),
  modificabili da ⚙︎ → tocca lo scadenzario.
- PC aziendale: verifica con l'ufficio IT che si possano installare Python e Tailscale.
  In alternativa puoi usare qualsiasi altro modo di esporre il server in HTTPS (parametri `--cert`/`--key`).

## Come arrivano le notifiche

| Situazione | Cosa succede |
|---|---|
| PC acceso, `pywebpush` installato (e stessa chiave su tutti i PC) | Il PC invia una notifica push all'ora esatta, anche con l'app chiusa. |
| PC acceso, senza `pywebpush` | La notifica compare quando apri l'app (o se è già aperta). |
| PC spento all'ora del promemoria | Il promemoria compare alla prossima apertura dell'app. |

Per non perdere promemoria, conviene avviare il server insieme al PC
(Windows: metti un collegamento ad `avvia.bat` nella cartella `shell:startup`).

## Modificare i file a mano

- `note.json` si può modificare con l'app chiusa: il server se ne accorge e lo rilegge.
- `note.md` viene **rigenerato** a ogni modifica: usalo per leggere, non per scrivere.
- Gli ambiti si cambiano dall'app: ⚙︎ → Ambiti (uno per riga). Un `#nuovoambito` scritto in una nota
  viene aggiunto all'elenco in automatico.

## Opzioni del server

| Opzione | Significato |
|---|---|
| `--file` | file JSON delle note (accanto vengono creati `note.md`, `config.json` col token e la chiave push) |
| `--name` | nome dello scadenzario mostrato nell'app (`Personale`, `Lavoro`, …) |
| `--areas` | ambiti iniziali separati da virgola (usati solo quando il file viene creato) |
| `--push-key` | file `vapid_private.pem` da usare (per condividere la chiave tra più PC) |
| `--port` | porta (predefinita 8765) |
| `--cert` / `--key` | certificato e chiave per HTTPS senza Tailscale |

## File del progetto

```
server.py              server (solo libreria standard di Python; pywebpush opzionale)
static/index.html      interfaccia dell'app
static/app.js          logica: cattura, elenco, coda offline, notifiche
static/parse.js        interpretazione del testo ("domani alle 9", "#lavoro", …)
static/sw.js           service worker: funzionamento offline e notifiche push
static/manifest.webmanifest   icona, scorciatoie, condivisione
```

## API (se vuoi collegarci altro, ad esempio script o Comandi Rapidi di iOS)

Ogni scadenzario ha le sue API sul suo PC. Ogni richiesta richiede l'intestazione `Authorization: Bearer <token>`.

| Metodo | Percorso | Descrizione |
|---|---|---|
| GET | `/api/notes` | elenco di note e ambiti |
| POST | `/api/notes` | crea una nota `{text, area?, due?, remind_at?}` (date ISO 8601) |
| PATCH | `/api/notes/<id>` | modifica i campi (`done: true` per completarla) |
| DELETE | `/api/notes/<id>` | elimina la nota |
| PUT | `/api/areas` | sostituisce l'elenco degli ambiti `{areas: [...]}` |
