#!/usr/bin/env python3
"""Promemoria: server locale per appuntare idee e scadenze dal telefono.

Il server gira sul PC e:
  * serve l'app web (PWA) da installare sul telefono;
  * salva tutte le note in un file JSON (fonte dei dati) e ne esporta
    una copia leggibile in Markdown, divisa per ambito e scadenza;
  * controlla i promemoria e li invia come notifiche push al telefono
    (se il pacchetto opzionale ``pywebpush`` e' installato).

Uso:
    python server.py --file "C:/Users/io/Documenti/note.json"

Solo la libreria standard e' necessaria; ``pywebpush`` serve per le
notifiche quando l'app sul telefono e' chiusa.
"""

from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
import secrets
import ssl
import sys
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / "static"
CHECK_INTERVAL_S = 20

DEFAULT_AREAS = ["Lavoro", "Personale", "Casa", "Salute", "Finanze", "Idee"]

WEEKDAYS = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"]


# --------------------------------------------------------------------------
# Utilita' per le date
# --------------------------------------------------------------------------

def parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.astimezone()  # ora locale del PC
    return dt


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def fmt_local(dt: datetime) -> str:
    loc = dt.astimezone()
    return f"{WEEKDAYS[loc.weekday()]} {loc:%d/%m/%Y %H:%M}"


# --------------------------------------------------------------------------
# Archivio note (file JSON + esportazione Markdown)
# --------------------------------------------------------------------------

class Store:
    def __init__(self, path: Path, default_areas: list[str] | None = None):
        self.path = path
        self.default_areas = default_areas or list(DEFAULT_AREAS)
        self.md_path = path.with_suffix(".md")
        self.lock = threading.RLock()
        self._mtime = 0.0
        self.data: dict = {"areas": list(self.default_areas), "notes": [], "push_subscriptions": []}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if self.path.exists():
            self._load()
        else:
            self._save()

    # -- I/O ---------------------------------------------------------------
    def _load(self) -> None:
        with self.path.open("r", encoding="utf-8") as fh:
            loaded = json.load(fh)
        loaded.setdefault("areas", list(self.default_areas))
        loaded.setdefault("notes", [])
        loaded.setdefault("push_subscriptions", [])
        self.data = loaded
        self._mtime = self.path.stat().st_mtime

    def refresh(self) -> None:
        """Ricarica il file se e' stato modificato a mano sul PC."""
        with self.lock:
            try:
                mtime = self.path.stat().st_mtime
            except FileNotFoundError:
                self._save()
                return
            if mtime != self._mtime:
                try:
                    self._load()
                except (json.JSONDecodeError, OSError) as exc:
                    print(f"[!] Impossibile rileggere {self.path}: {exc}", file=sys.stderr)

    def _save(self) -> None:
        tmp = self.path.with_suffix(".json.tmp")
        with tmp.open("w", encoding="utf-8") as fh:
            json.dump(self.data, fh, ensure_ascii=False, indent=2)
        os.replace(tmp, self.path)
        self._mtime = self.path.stat().st_mtime
        self._export_markdown()

    def _export_markdown(self) -> None:
        notes = [n for n in self.data["notes"] if not n.get("deleted")]
        open_notes = [n for n in notes if not n.get("done")]
        lines = ["# Promemoria", "", f"_Aggiornato: {fmt_local(now_utc())}_", ""]

        horizon = now_utc() + timedelta(days=14)
        upcoming = sorted(
            (n for n in open_notes if parse_dt(n.get("due")) and parse_dt(n["due"]) <= horizon),
            key=lambda n: parse_dt(n["due"]),
        )
        if upcoming:
            lines += ["## Prossime scadenze (14 giorni)", ""]
            for n in upcoming:
                late = " **SCADUTA**" if parse_dt(n["due"]) < now_utc() else ""
                lines.append(f"- {fmt_local(parse_dt(n['due']))} · [{n.get('area') or 'Senza ambito'}] {n['text']}{late}")
            lines.append("")

        areas = list(self.data["areas"])
        for n in notes:
            if (n.get("area") or "Senza ambito") not in areas:
                areas.append(n.get("area") or "Senza ambito")
        for area in areas:
            group = [n for n in open_notes if (n.get("area") or "Senza ambito") == area]
            if not group:
                continue
            lines += [f"## {area}", ""]
            with_due = sorted((n for n in group if parse_dt(n.get("due"))), key=lambda n: parse_dt(n["due"]))
            no_due = sorted((n for n in group if not parse_dt(n.get("due"))), key=lambda n: n.get("created", ""))
            if with_due:
                lines += ["### Con scadenza", ""]
                for n in with_due:
                    extra = ""
                    if parse_dt(n.get("remind_at")):
                        extra = f" (promemoria {fmt_local(parse_dt(n['remind_at']))})"
                    lines.append(f"- [ ] **{fmt_local(parse_dt(n['due']))}** — {n['text']}{extra}")
                lines.append("")
            if no_due:
                lines += ["### Idee e note", ""]
                for n in no_due:
                    lines.append(f"- [ ] {n['text']}")
                lines.append("")

        done = sorted((n for n in notes if n.get("done")), key=lambda n: n.get("done_at", ""), reverse=True)[:50]
        if done:
            lines += ["## Completate (ultime 50)", ""]
            for n in done:
                lines.append(f"- [x] [{n.get('area') or 'Senza ambito'}] {n['text']}")
            lines.append("")

        tmp = self.md_path.with_suffix(".md.tmp")
        tmp.write_text("\n".join(lines), encoding="utf-8")
        os.replace(tmp, self.md_path)

    # -- Operazioni ----------------------------------------------------------
    def snapshot(self) -> dict:
        with self.lock:
            self.refresh()
            return {
                "areas": list(self.data["areas"]),
                "notes": [n for n in self.data["notes"] if not n.get("deleted")],
                "server_time": iso(now_utc()),
            }

    def _find(self, note_id: str) -> dict | None:
        for n in self.data["notes"]:
            if n["id"] == note_id:
                return n
        return None

    @staticmethod
    def _clean(payload: dict) -> dict:
        out = {}
        if "text" in payload:
            out["text"] = str(payload["text"]).strip()[:2000]
        if "area" in payload:
            out["area"] = (str(payload["area"]).strip()[:60] or None) if payload["area"] else None
        for key in ("due", "remind_at"):
            if key in payload:
                dt = parse_dt(payload[key])
                out[key] = iso(dt) if dt else None
        if "done" in payload:
            out["done"] = bool(payload["done"])
        return out

    def upsert(self, payload: dict) -> dict:
        """Crea una nota (o aggiorna se l'id esiste gia': la coda offline
        del telefono puo' reinviare la stessa nota senza duplicarla)."""
        fields = self._clean(payload)
        if not fields.get("text"):
            raise ValueError("Il testo della nota e' obbligatorio")
        with self.lock:
            self.refresh()
            note_id = str(payload.get("id") or uuid.uuid4())
            note = self._find(note_id)
            if note is None:
                note = {
                    "id": note_id,
                    "text": "",
                    "area": None,
                    "due": None,
                    "remind_at": None,
                    "done": False,
                    "notified": False,
                    "created": payload.get("created") or iso(now_utc()),
                }
                self.data["notes"].append(note)
            self._apply(note, fields)
            self._save()
            return note

    def update(self, note_id: str, payload: dict) -> dict | None:
        fields = self._clean(payload)
        with self.lock:
            self.refresh()
            note = self._find(note_id)
            if note is None or note.get("deleted"):
                return None
            self._apply(note, fields)
            self._save()
            return note

    def _apply(self, note: dict, fields: dict) -> None:
        if "remind_at" in fields and fields["remind_at"] != note.get("remind_at"):
            note["notified"] = False  # nuovo orario: il promemoria va rinviato
        note.update(fields)
        if note.get("area") and note["area"] not in self.data["areas"]:
            self.data["areas"].append(note["area"])
        if fields.get("done"):
            note["done_at"] = iso(now_utc())
        note["updated"] = iso(now_utc())

    def delete(self, note_id: str) -> bool:
        with self.lock:
            self.refresh()
            before = len(self.data["notes"])
            self.data["notes"] = [n for n in self.data["notes"] if n["id"] != note_id]
            if len(self.data["notes"]) == before:
                return False
            self._save()
            return True

    def set_areas(self, areas: list[str]) -> list[str]:
        clean = []
        for a in areas:
            a = str(a).strip()[:60]
            if a and a not in clean:
                clean.append(a)
        with self.lock:
            self.refresh()
            self.data["areas"] = clean
            self._save()
            return clean

    def add_subscription(self, sub: dict) -> None:
        """``sub`` e' la sottoscrizione push del telefono; ``src`` (facoltativo)
        e' l'id con cui il telefono identifica questo scadenzario."""
        sub = {k: sub[k] for k in ("endpoint", "keys", "src") if k in sub}
        with self.lock:
            self.refresh()
            subs = self.data["push_subscriptions"]
            subs[:] = [s for s in subs if s.get("endpoint") != sub.get("endpoint")]
            subs.append(sub)
            self._save()

    def remove_subscription(self, endpoint: str) -> None:
        with self.lock:
            subs = self.data["push_subscriptions"]
            subs[:] = [s for s in subs if s.get("endpoint") != endpoint]
            self._save()

    def due_reminders(self) -> list[dict]:
        with self.lock:
            self.refresh()
            now = now_utc()
            return [
                dict(n)
                for n in self.data["notes"]
                if not n.get("done")
                and not n.get("deleted")
                and not n.get("notified")
                and parse_dt(n.get("remind_at"))
                and parse_dt(n["remind_at"]) <= now
            ]

    def mark_notified(self, note_id: str) -> None:
        with self.lock:
            note = self._find(note_id)
            if note:
                note["notified"] = True
                self._save()


# --------------------------------------------------------------------------
# Notifiche push (opzionali)
# --------------------------------------------------------------------------

class Pusher:
    def __init__(self, config_dir: Path, contact: str, key_file: str | None = None):
        self.enabled = False
        self.public_key_b64 = None
        self.contact = contact
        try:
            from py_vapid import Vapid  # type: ignore
            from pywebpush import WebPushException, webpush  # type: ignore
            from cryptography.hazmat.primitives import serialization
        except ImportError:
            print("[i] pywebpush non installato: le notifiche arriveranno solo con l'app aperta.")
            print("    Per riceverle sempre: pip install pywebpush")
            return
        self._webpush = webpush
        self._exc = WebPushException
        key_path = Path(key_file).expanduser() if key_file else config_dir / "vapid_private.pem"
        if key_path.exists():
            vapid = Vapid.from_file(str(key_path))
        else:
            vapid = Vapid()
            vapid.generate_keys()
            vapid.save_key(str(key_path))
        raw = vapid.public_key.public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
        )
        self.public_key_b64 = base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
        self.key_path = str(key_path)
        self.enabled = True

    def send(self, store: Store, payload: dict) -> int:
        if not self.enabled:
            return 0
        sent = 0
        for sub in list(store.data["push_subscriptions"]):
            info = {"endpoint": sub.get("endpoint"), "keys": sub.get("keys", {})}
            try:
                self._webpush(
                    subscription_info=info,
                    data=json.dumps({**payload, "src": sub.get("src")}),
                    vapid_private_key=self.key_path,
                    vapid_claims={"sub": f"mailto:{self.contact}"},
                    ttl=24 * 3600,
                )
                sent += 1
            except self._exc as exc:  # type: ignore[misc]
                status = getattr(getattr(exc, "response", None), "status_code", None)
                if status in (404, 410):
                    store.remove_subscription(sub.get("endpoint", ""))
                else:
                    print(f"[!] Invio push fallito: {exc}", file=sys.stderr)
            except Exception as exc:  # rete assente, ecc.
                print(f"[!] Invio push fallito: {exc}", file=sys.stderr)
        return sent


def reminder_loop(store: Store, pusher: Pusher, stop: threading.Event, name: str) -> None:
    while not stop.is_set():
        try:
            for note in store.due_reminders():
                payload = {
                    "title": f"⏰ {name} · {note.get('area') or 'Promemoria'}",
                    "body": note["text"]
                    + (f"\nScadenza: {fmt_local(parse_dt(note['due']))}" if parse_dt(note.get("due")) else ""),
                    "id": note["id"],
                }
                sent = pusher.send(store, payload)
                # Anche se il push non parte (nessun telefono iscritto o rete
                # assente) l'app mostra comunque il promemoria all'apertura.
                store.mark_notified(note["id"])
                print(f"[{datetime.now():%H:%M}] Promemoria: {note['text'][:60]} (push inviati: {sent})")
        except Exception as exc:
            print(f"[!] Errore nel controllo promemoria: {exc}", file=sys.stderr)
        stop.wait(CHECK_INTERVAL_S)


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------

def make_handler(store: Store, pusher: Pusher, token: str, name: str):
    class Handler(BaseHTTPRequestHandler):
        server_version = "Promemoria/1.0"

        def log_message(self, fmt, *args):  # meno rumore in console
            if "/api/" in (args[0] if args else ""):
                return
            super().log_message(fmt, *args)

        # -- CORS: l'app installata da un PC deve poter parlare anche con
        # l'altro (es. app installata dal PC di casa -> scadenzario del lavoro).
        # L'accesso resta protetto dal token: nessun cookie viene usato.
        def end_headers(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            super().end_headers()

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Max-Age", "86400")
            if self.headers.get("Access-Control-Request-Private-Network"):
                self.send_header("Access-Control-Allow-Private-Network", "true")
            self.end_headers()

        # -- helper ---------------------------------------------------------
        def _json(self, status: int, body) -> None:
            data = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _body(self) -> dict:
            length = int(self.headers.get("Content-Length") or 0)
            if length > 1_000_000:
                raise ValueError("Richiesta troppo grande")
            raw = self.rfile.read(length) if length else b"{}"
            return json.loads(raw or b"{}")

        def _authorized(self) -> bool:
            header = self.headers.get("Authorization", "")
            return secrets.compare_digest(header, f"Bearer {token}")

        def _static(self, rel: str) -> None:
            rel = rel.lstrip("/") or "index.html"
            path = (STATIC_DIR / rel).resolve()
            if STATIC_DIR not in path.parents or not path.is_file():
                path = STATIC_DIR / "index.html"  # app a pagina singola
            data = path.read_bytes()
            ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            if path.suffix == ".webmanifest":
                ctype = "application/manifest+json"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            if path.name == "sw.js":
                self.send_header("Service-Worker-Allowed", "/")
            self.end_headers()
            self.wfile.write(data)

        # -- routing --------------------------------------------------------
        def _route(self, method: str) -> None:
            path = urlparse(self.path).path
            if not path.startswith("/api/"):
                if method == "GET":
                    return self._static(path)
                return self._json(405, {"error": "Metodo non consentito"})
            if path == "/api/ping":
                auth = self._authorized()
                return self._json(200, {"ok": True, "auth": auth, "name": name if auth else None})
            if not self._authorized():
                return self._json(401, {"error": "Token mancante o errato"})
            try:
                return self._api(method, path)
            except (ValueError, json.JSONDecodeError) as exc:
                return self._json(400, {"error": str(exc)})

        def _api(self, method: str, path: str) -> None:
            parts = path.strip("/").split("/")  # ["api", ...]
            if parts[1:] == ["notes"]:
                if method == "GET":
                    return self._json(200, {**store.snapshot(), "name": name})
                if method == "POST":
                    return self._json(201, store.upsert(self._body()))
            if len(parts) == 3 and parts[1] == "notes":
                if method == "PATCH":
                    note = store.update(parts[2], self._body())
                    return self._json(200, note) if note else self._json(404, {"error": "Nota non trovata"})
                if method == "DELETE":
                    ok = store.delete(parts[2])
                    return self._json(200, {"ok": True}) if ok else self._json(404, {"error": "Nota non trovata"})
            if parts[1:] == ["areas"] and method == "PUT":
                return self._json(200, {"areas": store.set_areas(self._body().get("areas", []))})
            if parts[1:] == ["push", "key"] and method == "GET":
                return self._json(200, {"enabled": pusher.enabled, "key": pusher.public_key_b64})
            if parts[1:] == ["push", "subscribe"] and method == "POST":
                sub = self._body()
                if not sub.get("endpoint"):
                    raise ValueError("Sottoscrizione non valida")
                store.add_subscription(sub)
                return self._json(200, {"ok": True})
            if parts[1:] == ["push", "test"] and method == "POST":
                n = pusher.send(store, {"title": f"Promemoria · {name}", "body": "Le notifiche funzionano ✅", "id": "test"})
                return self._json(200, {"sent": n})
            return self._json(404, {"error": "Percorso sconosciuto"})

        def do_GET(self):
            self._route("GET")

        def do_POST(self):
            self._route("POST")

        def do_PATCH(self):
            self._route("PATCH")

        def do_PUT(self):
            self._route("PUT")

        def do_DELETE(self):
            self._route("DELETE")

    return Handler


def load_config(config_dir: Path) -> dict:
    cfg_path = config_dir / "config.json"
    cfg = {}
    if cfg_path.exists():
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    if not cfg.get("token"):
        cfg["token"] = secrets.token_urlsafe(18)
        cfg_path.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    return cfg


def main() -> None:
    ap = argparse.ArgumentParser(description="Server Promemoria (idee e scadenze)")
    ap.add_argument("--file", default=str(Path.home() / "Promemoria" / "note.json"),
                    help="File JSON dove salvare le note (accanto viene creato il .md)")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--cert", help="Certificato TLS (opzionale, per HTTPS diretto)")
    ap.add_argument("--key", help="Chiave privata TLS (opzionale)")
    ap.add_argument("--name", default="Personale",
                    help="Nome dello scadenzario mostrato nell'app (es. Personale, Lavoro)")
    ap.add_argument("--areas", help="Ambiti iniziali separati da virgola (solo per un file nuovo)")
    ap.add_argument("--push-key", help="File vapid_private.pem da usare: per far arrivare le notifiche "
                    "di piu' PC alla stessa app, tutti i PC devono usare lo stesso file")
    ap.add_argument("--contact", default="promemoria@example.com",
                    help="Email di contatto richiesta dal protocollo Web Push")
    args = ap.parse_args()

    data_file = Path(args.file).expanduser().resolve()
    config_dir = data_file.parent
    areas = [a.strip() for a in args.areas.split(",") if a.strip()] if args.areas else None
    store = Store(data_file, areas)
    cfg = load_config(config_dir)
    pusher = Pusher(config_dir, args.contact, args.push_key)

    stop = threading.Event()
    threading.Thread(target=reminder_loop, args=(store, pusher, stop, args.name), daemon=True).start()

    httpd = ThreadingHTTPServer((args.host, args.port), make_handler(store, pusher, cfg["token"], args.name))
    scheme = "http"
    if args.cert and args.key:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(args.cert, args.key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        scheme = "https"

    print("=" * 64)
    print(f" Promemoria in esecuzione – scadenzario \"{args.name}\"")
    print(f"   Note salvate in : {data_file}")
    print(f"   Versione leggibile: {data_file.with_suffix('.md')}")
    print(f"   Indirizzo locale : {scheme}://localhost:{args.port}/?t={cfg['token']}")
    print(f"   Notifiche push   : {'attive' if pusher.enabled else 'disattivate (pip install pywebpush)'}")
    if pusher.enabled:
        print(f"   Chiave push      : {pusher.key_path}")
    print("   Apri sul telefono l'indirizzo HTTPS (vedi README) aggiungendo ?t=<token>")
    print("=" * 64)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        httpd.server_close()


if __name__ == "__main__":
    main()
