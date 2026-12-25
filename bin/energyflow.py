#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
energyflow – LoxBerry-Plugin-Daemon für die Energiefluss-Visualisierung

* liest Netz, PV, Heimspeicher, Wallbox und Wärmepumpe aus MQTT-Topics, direkt vom
  Loxone Miniserver oder (Netz, PV-Zähler) aus dem Live-Topic des Plugins smashm2
* berechnet Hausverbrauch, Autarkie, Eigenverbrauch, Tageswerte und den 24-h-Verlauf
* veröffentlicht die Werte über den LoxBerry-MQTT-Broker unter <topic>/... und auf Wunsch
  zusätzlich unter den bisherigen Topics von smashm2 (bis smashm2 1.x)
* schreibt den Zustand für die Weboberfläche und die Kiosk-Ansicht nach /dev/shm/energyflow/
"""

import argparse
import base64
import fcntl
import json
import logging
import os
import re
import signal
import socket
import ssl
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from minimqtt import MiniMQTT  # noqa: E402

VERSION = "1.2.0"
PLUGIN = "energyflow"
# Pfade: Die Platzhalter REPLACELB... ersetzt der LoxBerry-Installer bei der Installation.
LBHOME = os.environ.get("LBHOMEDIR") or "REPLACELBHOMEDIR"
LBPCONFIG = "REPLACELBPCONFIGDIR"
LBPDATA = "REPLACELBPDATADIR"
LBPLOG = "REPLACELBPLOGDIR"

COLORS = {"pv": "#f7b928", "imp": "#f26464", "exp": "#2fcf7a", "bat": "#35c6e8",
          "house": "#8b93ff", "wb": "#e07ce8", "hp": "#ff8c42"}

DEFAULT_CONFIG = {
    "enabled": True,
    "mqtt": {
        "topic": "energyflow",
        "use_loxberry": True,
        "host": "localhost",
        "port": 1883,
        "user": "",
        "pass": "",
        "retain": True,
        # Weiterleitung der eigenen Topics an den Miniserver: all | core | none
        "forward": "core",
        # Zusätzlich unter dem Basis-Topic von smashm2 veröffentlichen (Werte wie bis smashm2 1.x), leer = aus
        "compat_topic": "",
    },
    "publish": {
        "throttle": 5,            # nur jede x-te Sekunde senden (2-10), gemittelt
        "only_changed": True,
    },
    "grid": {
        "source": "smashm2",      # smashm2 (Live-Topic) | mqtt | loxone
        "smashm2_topic": "smashm2",
        "power_topic": "",
        "power_io": "",
        "power_positive": "import",   # import = positive Werte sind Bezug | export
        "factor": 1.0,
    },
    "pv": {
        "source": "none",         # none | mqtt | loxone | meter (Energy Meter aus smashm2)
        "topic": "",
        "power_io": "",
        "meter_serial": "",
        "meter_direction": "export",
        "factor": 1.0,
    },
    "battery": {
        "source": "none",         # none | mqtt | loxone
        "power_topic": "",
        "soc_topic": "",
        "power_io": "",
        "soc_io": "",
        "power_positive": "discharge",  # discharge | charge
        "factor": 1.0,
    },
    "wallbox": {
        "source": "none",         # none | mqtt | loxone
        "power_topic": "",
        "soc_topic": "",
        "power_io": "",
        "soc_io": "",
        "power_positive": "charge",  # charge = positive Werte laden das Fahrzeug | discharge
        "factor": 1.0,
    },
    "heatpump": {
        "source": "none",         # none | mqtt | loxone – nur Verbrauch (W)
        "power_topic": "",
        "power_io": "",
        "factor": 1.0,
    },
    "loxone": {
        "miniserver": "1",
        "interval": 5,
    },
    "external": {
        "timeout_h": 48,          # Werte aus MQTT gelten so lange (Loxone sendet nur bei Änderung)
    },
    "visu": {
        "public": False,
        "max_power": 10000,
        "colors": dict(COLORS),
        "kiosk": {
            "lite": "auto",       # auto | on | off – sparsame Darstellung für alte Tablets
            "night": False,
            "night_from": "22:00",
            "night_to": "06:00",
            "night_level": 15,    # Helligkeit in % während der Nacht (0 = schwarz)
            "shift": True,        # Anzeige alle paar Minuten um wenige Pixel verschieben (gegen Nachbilder)
        },
    },
    # Abdunkeln der Wandanzeige von außen steuern (z. B. Präsenz in Loxone): 1 = dunkel, 0 = hell.
    # Ohne gültigen Wert gilt der Zeitplan des Nachtmodus.
    "dim": {
        "source": "none",         # none | mqtt | loxone
        "topic": "",
        "io": "",
    },
}

# Werte, die energyflow selbst ermittelt (nicht unter dem smashm2-Topic, das liefert smashm2 selbst)
OWN_ONLY = {"grid/power", "grid/import", "grid/export", "today/energy_import", "today/energy_export"}
COMPAT_TODAY = ("pv_energy", "house_energy", "wallbox_charge_energy", "wallbox_discharge_energy",
                "heatpump_energy", "autarky", "selfconsumption")

log = logging.getLogger("energyflow")
OK = 25
logging.addLevelName(OK, "OK")


# --------------------------------------------------------------------- Logging nach LoxBerry-Vorgabe
class LoxBerryLogHandler(logging.Handler):
    """Schreibt im LoxBerry-Logformat: 'HH:MM:SS.mmm <LEVEL> Meldung' (auf max_bytes begrenzt, tmpfs)."""
    TAGS = {logging.DEBUG: "DEBUG", logging.INFO: "INFO", OK: "OK", logging.WARNING: "WARNING",
            logging.ERROR: "ERROR", logging.CRITICAL: "CRITICAL"}

    def __init__(self, path, max_bytes=1024 * 1024):
        super().__init__()
        self.path = path
        self.max_bytes = max_bytes
        if not os.path.exists(path) or os.path.getsize(path) == 0:
            self._write("=" * 80 + "\n<LOGSTART> %s TASK STARTED\n<LOGSTART> energyflow Daemon\n"
                        % datetime.now().strftime("%d.%m.%Y %H:%M:%S"))

    def _write(self, text):
        with open(self.path, "a", encoding="utf-8") as f:
            f.write(text)

    def emit(self, record):
        try:
            now = datetime.now()
            tag = self.TAGS.get(record.levelno, record.levelname)
            msg = record.getMessage().replace("\n", " ")
            if record.exc_info:
                msg += " | " + "".join(traceback.format_exception(*record.exc_info)).strip().replace("\n", " | ")
            self._write("%s.%03d <%s> %s\n" % (now.strftime("%H:%M:%S"), now.microsecond // 1000, tag, msg))
            if os.path.getsize(self.path) > self.max_bytes:
                with open(self.path, "rb") as f:
                    f.seek(-self.max_bytes // 4, os.SEEK_END)
                    tail = f.read().split(b"\n", 1)[-1]
                with open(self.path, "wb") as f:
                    f.write(b"<WARNING> Logdatei gekuerzt (tmpfs-Schutz)\n" + tail)
        except Exception:  # pragma: no cover
            self.handleError(record)

    def end(self):
        self._write("<LOGEND> %s TASK FINISHED\n" % datetime.now().strftime("%d.%m.%Y %H:%M:%S"))


def loxberry_loglevel(default=6):
    """Liest das in der Plugin-Verwaltung gesetzte Loglevel (0-7)."""
    try:
        with open(os.path.join(LBHOME, "data/system/plugindatabase.json")) as f:
            db = json.load(f)
    except (OSError, ValueError):
        return default
    stack = [db]
    while stack:
        n = stack.pop()
        if isinstance(n, dict):
            if str(n.get("folder", "")).lower() == PLUGIN and "loglevel" in n:
                try:
                    return int(n["loglevel"])
                except (TypeError, ValueError):
                    return default
            stack.extend(v for v in n.values() if isinstance(v, (dict, list)))
        elif isinstance(n, list):
            stack.extend(n)
    return default


def apply_loglevel(lb_level):
    m = {7: logging.DEBUG, 6: logging.INFO, 5: OK, 4: logging.WARNING, 3: logging.ERROR}
    logging.getLogger().setLevel(m.get(lb_level, logging.CRITICAL if lb_level < 3 else logging.DEBUG))


# --------------------------------------------------------------------- Helfer
def deep_merge(base, override):
    out = dict(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def atomic_write_json(path, data, pretty=False):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        if pretty:
            json.dump(data, f, indent=2, ensure_ascii=False)
        else:
            json.dump(data, f, separators=(",", ":"))
    os.replace(tmp, path)


def load_json(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def to_float(v):
    try:
        if isinstance(v, (bytes, bytearray)):
            v = v.decode("utf-8", "replace")
        if isinstance(v, str):
            v = v.strip()
            if v.startswith("{"):
                d = json.loads(v)
                for key in ("value", "val", "power", "state"):
                    if key in d:
                        return float(d[key])
                return None
            v = v.replace(",", ".")
        return float(v)
    except (ValueError, TypeError, json.JSONDecodeError):
        return None


def num_cfg(v, default=1.0):
    try:
        f = float(v)
        return f if f else default
    except (TypeError, ValueError):
        return default


def fmt(v):
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, float):
        if v.is_integer():
            return str(int(v))
        return repr(round(v, 4))
    return str(v)


def clean_topic(t, default):
    t = str(t or "").strip().strip("/")
    return t or default


def lbsconfig_path():
    return os.environ.get("LBSCONFIG", os.path.join(LBHOME, "config/system"))


def loxberry_mqtt():
    """MQTT-Zugangsdaten aus der LoxBerry-Systemkonfiguration (LB 3.x / MQTT Gateway 2.x)."""
    g = load_json(os.path.join(lbsconfig_path(), "general.json"), None)
    m = (g or {}).get("Mqtt")
    if m:
        return {"host": m.get("Brokerhost") or "localhost", "port": int(m.get("Brokerport") or 1883),
                "user": m.get("Brokeruser") or "", "pass": m.get("Brokerpass") or ""}
    return None


def subscription_lines(cfg):
    """Zeilen für mqtt_subscriptions.cfg (MQTT Gateway → Miniserver)."""
    t = clean_topic(cfg["mqtt"].get("topic"), "energyflow")
    mode = str(cfg["mqtt"].get("forward") or "core")
    lines = []
    if mode == "all":
        lines.append("%s/#" % t)
    elif mode == "core":
        lines += ["%s/%s" % (t, x) for x in ("grid/power", "pv/#", "battery/#", "wallbox/#", "heatpump/#",
                                             "house/#", "kpi/#", "today/#", "status")]
    c = clean_topic(cfg["mqtt"].get("compat_topic"), "")
    if c and c != t:
        lines += ["%s/%s" % (c, x) for x in ("pv/#", "battery/#", "wallbox/#", "heatpump/#", "house/#", "kpi/#")]
        lines += ["%s/today/%s" % (c, x) for x in COMPAT_TODAY]
    return lines


def sync_subscriptions(cfg, cfg_dir):
    path = os.path.join(cfg_dir, "mqtt_subscriptions.cfg")
    content = "".join(l + "\n" for l in subscription_lines(cfg))
    try:
        with open(path) as f:
            if f.read() == content:
                return
    except OSError:
        pass
    try:
        tmp = path + ".tmp"
        with open(tmp, "w") as f:
            f.write(content)
        os.replace(tmp, path)
        log.info("Weiterleitung an den Miniserver: %s", content.strip().replace("\n", ", ") or "keine")
    except OSError as e:
        log.warning("mqtt_subscriptions.cfg: %s", e)


# --------------------------------------------------------------------- Loxone Miniserver
def loxberry_miniserver(no="1"):
    """Zugangsdaten des Miniservers Nr. <no> aus der LoxBerry-Systemkonfiguration (general.json)."""
    g = load_json(os.path.join(lbsconfig_path(), "general.json"), None)
    if not g:
        return None
    all_ms = g.get("Miniserver") or {}
    ms = all_ms.get(str(no)) or (all_ms.get(sorted(all_ms)[0]) if all_ms and not str(no).strip() else None)
    if not ms or not ms.get("Ipaddress"):
        return None

    def raw(k):
        v = ms.get(k + "_raw")
        return v if v is not None else urllib.parse.unquote(str(ms.get(k) or ""))
    https = str(ms.get("Preferhttps", "")).lower() in ("1", "true", "on", "yes")
    port = ms.get("Porthttps") if https else ms.get("Port")
    return {"name": ms.get("Name") or "Miniserver %s" % no, "host": str(ms["Ipaddress"]).strip(),
            "port": int(port or (443 if https else 80)), "https": https,
            "user": raw("Admin"), "pass": raw("Pass")}


NUM_RE = re.compile(r"-?\d+(?:[.,]\d+)?")


class LoxonePoller(threading.Thread):
    """Fragt Werte (Bezeichnung oder UUID) zyklisch über /jdev/sps/io/<name> vom Miniserver ab."""

    def __init__(self, on_value):
        super().__init__(name="loxone", daemon=True)
        self.on_value = on_value
        self.ios = {}
        self.ms_no = "1"
        self.interval = 5.0
        self.wake = threading.Event()
        self.stop_ev = threading.Event()
        self.last_ok = 0
        self.error = ""
        self.ms_name = ""

    def configure(self, ios, ms_no, interval):
        self.ios, self.ms_no = {k: v for k, v in ios.items() if v}, str(ms_no or "1")
        try:
            self.interval = max(2.0, min(300.0, float(interval)))
        except (TypeError, ValueError):
            self.interval = 5.0
        self.error = ""
        self.wake.set()

    def stop(self):
        self.stop_ev.set()
        self.wake.set()

    def fetch(self, ms, name):
        scheme = "https" if ms["https"] else "http"
        url = "%s://%s:%d/jdev/sps/io/%s" % (scheme, ms["host"], ms["port"], urllib.parse.quote(name, safe=""))
        req = urllib.request.Request(url)
        if ms["user"]:
            tok = base64.b64encode(("%s:%s" % (ms["user"], ms["pass"])).encode("utf-8")).decode("ascii")
            req.add_header("Authorization", "Basic " + tok)
        ctx = None
        if ms["https"]:
            # Der Miniserver hat ein Zertifikat für seinen Loxone-Cloud-Namen, nicht für die LAN-IP
            ctx = ssl.create_default_context()
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
        try:
            with urllib.request.urlopen(req, timeout=4, context=ctx) as r:
                body = r.read(4096).decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code == 401:
                raise RuntimeError("Anmeldung am Miniserver abgelehnt (Benutzer/Passwort in LoxBerry prüfen)")
            raise RuntimeError("HTTP %s" % e.code)
        try:
            ll = json.loads(body).get("LL", {})
        except ValueError:
            raise RuntimeError("unerwartete Antwort")
        ll = {str(k).lower(): v for k, v in ll.items()}
        code = str(ll.get("code", "200"))
        if code != "200":
            raise RuntimeError("nicht gefunden oder keine Rechte (Code %s)" % code)
        val = ll.get("value")
        v = to_float(val)
        if v is None and val is not None:
            mt = NUM_RE.search(str(val))
            v = float(mt.group(0).replace(",", ".")) if mt else None
        if v is None:
            raise RuntimeError("kein Zahlenwert (%r)" % (val,))
        return v

    def run(self):
        while not self.stop_ev.is_set():
            ios = dict(self.ios)
            if ios:
                ms = loxberry_miniserver(self.ms_no)
                if not ms:
                    self._fail("Miniserver %s ist in LoxBerry nicht eingerichtet" % self.ms_no)
                else:
                    self.ms_name = ms["name"]
                    errs = []
                    for key, name in ios.items():
                        try:
                            self.on_value(key, self.fetch(ms, name))
                        except (RuntimeError, OSError) as e:
                            errs.append("„%s“ %s" % (name, e))
                    if errs:
                        self._fail("; ".join(errs))
                    else:
                        if self.error:
                            log.info("Miniserver %s: Werte werden wieder gelesen", ms["name"])
                        self.error = ""
                        self.last_ok = time.time()
            self.wake.wait(self.interval if ios else 3600)
            self.wake.clear()

    def _fail(self, msg):
        if msg != self.error:
            log.warning("Loxone-Abfrage: %s", msg)
        self.error = msg


# --------------------------------------------------------------------- Übernahme aus smashm2 (bis 1.x)
def smashm2_paths():
    cfg = os.environ.get("EF_SMASHM2_CFG") or os.path.join(LBHOME, "config/plugins/smashm2/smashm2.json")
    data = os.environ.get("EF_SMASHM2_DATA") or os.path.join(LBHOME, "data/plugins/smashm2")
    return cfg, data


def import_from_smashm2(cfg_path, datadir):
    """Erster Start: Einstellungen und Tageswerte für den Energiefluss aus smashm2 übernehmen.

    Bis smashm2 1.2 steckte die Visualisierung in smashm2. Deren Einstellungen bleiben in smashm2.json
    auch nach dem Update auf smashm2 2.0 erhalten und werden hier einmalig übernommen."""
    src_cfg, src_data = smashm2_paths()
    old = load_json(src_cfg, None)
    if not isinstance(old, dict):
        return False
    srcs = ("pv", "battery", "wallbox", "heatpump")
    has_flow = any(str((old.get(k) or {}).get("source", "none")) != "none" for k in srcs)
    n = json.loads(json.dumps(DEFAULT_CONFIG))
    om = old.get("mqtt") or {}
    for k in ("use_loxberry", "host", "port", "user", "pass", "retain"):
        if k in om:
            n["mqtt"][k] = om[k]
    old_topic = clean_topic(om.get("topic"), "smashm2")
    n["grid"]["smashm2_topic"] = old_topic
    pub = old.get("publish") or {}
    if "throttle" in pub:
        n["publish"]["throttle"] = pub["throttle"]
    if "only_changed" in pub:
        n["publish"]["only_changed"] = pub["only_changed"]
    for k in srcs + ("loxone", "external"):
        if isinstance(old.get(k), dict):
            n[k] = deep_merge(n[k], {kk: vv for kk, vv in old[k].items() if kk in n[k]})
    ov = old.get("visu") or {}
    for k in ("public", "max_power"):
        if k in ov:
            n["visu"][k] = ov[k]
    if isinstance(ov.get("colors"), dict):
        n["visu"]["colors"] = deep_merge(n["visu"]["colors"], ov["colors"])
    if has_flow:
        # Loxone liest die Werte bisher unter smashm2/… – dort weiter veröffentlichen, die eigenen Topics
        # zunächst nicht zusätzlich an den Miniserver schicken
        n["mqtt"]["compat_topic"] = old_topic
        n["mqtt"]["forward"] = "none"
    n["_imported"] = {"from": "smashm2", "at": int(time.time()), "flow_sources": has_flow}
    os.makedirs(os.path.dirname(os.path.abspath(cfg_path)), exist_ok=True)
    atomic_write_json(cfg_path, n, pretty=True)
    log.log(OK, "Einstellungen aus smashm2 übernommen (%s)", src_cfg)
    # Tageswerte, Verlauf und letzte externe Werte übernehmen, sofern sie zum Energiefluss passen
    os.makedirs(datadir, exist_ok=True)
    today = datetime.now().strftime("%Y-%m-%d")
    daily = load_json(os.path.join(src_data, "daily.json"), None)
    if isinstance(daily, dict) and daily.get("date") == today and "pv_kwh" in daily:
        atomic_write_json(os.path.join(datadir, "daily.json"), daily)
    hist = load_json(os.path.join(src_data, "history.json"), None)
    if isinstance(hist, list) and hist and all(isinstance(r, list) and len(r) == 7 for r in hist[-5:]):
        atomic_write_json(os.path.join(datadir, "history.json"), hist)
    ext = load_json(os.path.join(src_data, "ext.json"), None)
    if isinstance(ext, dict):
        atomic_write_json(os.path.join(datadir, "ext.json"), ext)
    return True


def smashm2_info():
    """Läuft smashm2 auf diesem LoxBerry und in welcher Version? (aus dessen Statusdatei)"""
    st = load_json(os.environ.get("EF_SMASHM2_STATE") or "/dev/shm/smashm2/state.json", None)
    if not isinstance(st, dict):
        return None
    return {"version": str(st.get("version") or ""), "age": round(time.time() - float(st.get("ts") or 0), 1)}


def version_tuple(v):
    try:
        return tuple(int(x) for x in str(v).split(".")[:3])
    except ValueError:
        return (0,)


# --------------------------------------------------------------------- Daemon
class Daemon:
    # Quellen: (Abschnitt, Topic-Feld, Loxone-Feld, interner Schlüssel)
    SOURCES = (("grid", "power_topic", "power_io", "grid_power"),
               ("pv", "topic", "power_io", "pv"),
               ("battery", "power_topic", "power_io", "bat_power"),
               ("battery", "soc_topic", "soc_io", "bat_soc"),
               ("wallbox", "power_topic", "power_io", "wb_power"),
               ("wallbox", "soc_topic", "soc_io", "wb_soc"),
               ("heatpump", "power_topic", "power_io", "hp_power"),
               ("dim", "topic", "io", "dim"))

    def __init__(self, args):
        self.args = args
        self.cfg_path = args.config
        self.runtime = args.runtime
        self.datadir = args.data
        os.makedirs(self.runtime, exist_ok=True)
        os.makedirs(self.datadir, exist_ok=True)
        self.cfg = json.loads(json.dumps(DEFAULT_CONFIG))
        self.cfg_mtime = None
        self.stop_ev = threading.Event()
        self.started = time.time()

        self.ext = {}        # key -> (wert, zeit)
        self.ext_src = {}    # key -> Topic, von dem der Wert stammt
        self.ext_topics = {}
        self.live = None     # letztes Live-Telegramm von smashm2
        self.live_rx = 0
        self.live_topic = None
        self.live_count = 0
        self.mqtt = None
        self.mqtt_sig = None
        self.published = {}
        self.acc = []
        self.last_pub = 0
        self.last_topics = {}
        self.last_full_pub = 0
        self.last_lastupdate = 0
        self.lox = LoxonePoller(self.on_loxone_value)
        self.lox.start()
        self.lox_keys = set()

        self.daily = load_json(os.path.join(self.datadir, "daily.json"), {}) or {}
        self.history = load_json(os.path.join(self.datadir, "history.json"), []) or []
        self.history = [r for r in self.history if isinstance(r, list) and len(r) == 7 and r[0] > time.time() - 86400]
        # letzte externe Werte über einen Neustart retten (Loxone sendet unveränderte Werte nicht erneut)
        for k, e in (load_json(os.path.join(self.datadir, "ext.json"), {}) or {}).items():
            try:
                self.ext[k] = (float(e[0]), float(e[1]))
                self.ext_src[k] = str(e[2])
            except (TypeError, ValueError, IndexError):
                pass
        self.min_acc = None
        self.last_integ = None
        self.last_persist = time.time()
        self.flow = {"valid": False}
        self.last_loglevel_check = 0
        self.smashm2 = None
        self.last_sm_check = 0

    # ------------------------------------------------------------ Config
    def load_config(self, force=False):
        try:
            mtime = os.path.getmtime(self.cfg_path)
        except OSError:
            mtime = None
        if not force and mtime == self.cfg_mtime:
            return False
        self.cfg_mtime = mtime
        user = load_json(self.cfg_path, {}) if mtime else {}
        self.cfg = deep_merge(DEFAULT_CONFIG, user if isinstance(user, dict) else {})
        self.acc = []
        log.info("Konfiguration geladen (Netz: %s, PV: %s, Speicher: %s, Wallbox: %s, Wärmepumpe: %s)",
                 self.cfg["grid"]["source"], self.cfg["pv"]["source"], self.cfg["battery"]["source"],
                 self.cfg["wallbox"]["source"], self.cfg["heatpump"]["source"])
        self.configure_loxone()
        sync_subscriptions(self.cfg, os.path.dirname(os.path.abspath(self.cfg_path)))
        return True

    def configure_loxone(self):
        ios = {}
        for sec, _t, io, key in self.SOURCES:
            c = self.cfg[sec]
            if c.get("source") == "loxone" and str(c.get(io) or "").strip():
                ios[key] = str(c.get(io)).strip()
        new = set(ios)
        if new != self.lox_keys:
            for k in self.lox_keys | new:
                self.ext.pop(k, None)
        self.lox_keys = new
        lc = self.cfg.get("loxone") or {}
        self.lox.configure(ios, lc.get("miniserver", "1"), lc.get("interval", 5))

    def on_loxone_value(self, key, v):
        if key in self.lox_keys:
            self.ext[key] = (v, time.time())

    @property
    def topic(self):
        return clean_topic(self.cfg["mqtt"].get("topic"), "energyflow")

    @property
    def compat(self):
        c = clean_topic(self.cfg["mqtt"].get("compat_topic"), "")
        return c if c and c != self.topic else ""

    # ------------------------------------------------------------ MQTT
    def mqtt_params(self):
        m = self.cfg["mqtt"]
        if m.get("use_loxberry", True):
            lb = loxberry_mqtt()
            if lb:
                return lb
            log.warning("Keine LoxBerry-MQTT-Zugangsdaten gefunden – nutze Plugin-Einstellungen")
        return {"host": m.get("host") or "localhost", "port": int(m.get("port") or 1883),
                "user": m.get("user") or "", "pass": m.get("pass") or ""}

    def ensure_mqtt(self):
        p = self.mqtt_params()
        sig = (p["host"], p["port"], p["user"], p["pass"], self.topic)
        if self.mqtt and sig == self.mqtt_sig:
            self.update_subscriptions()
            return
        if self.mqtt:
            self.mqtt.publish("%s/status" % self.mqtt_sig[4], "offline", retain=True)
            self.mqtt.stop()
        self.mqtt_sig = sig
        self.published = {}
        status = "%s/status" % self.topic
        self.mqtt = MiniMQTT("energyflow-%s-%d" % (socket.gethostname(), os.getpid()),
                             host=p["host"], port=p["port"], user=p["user"], password=p["pass"],
                             will_topic=status, will_payload="offline", will_retain=True,
                             on_message=self.on_mqtt_message, on_connect=self.on_mqtt_connect)
        self.ext_topics = {}
        self.live_topic = None
        self.update_subscriptions()
        self.mqtt.start()

    def update_subscriptions(self):
        want = {}
        for sec, tf, _io, key in self.SOURCES:
            c = self.cfg[sec]
            t = str(c.get(tf) or "").strip()
            if c.get("source") == "mqtt" and t:
                want[t] = key
        live = None
        if self.cfg["grid"]["source"] == "smashm2" or self.cfg["pv"]["source"] == "meter":
            live = "%s/live" % clean_topic(self.cfg["grid"].get("smashm2_topic"), "smashm2")
        if want != self.ext_topics or live != self.live_topic:
            self.ext_topics = want
            if live != self.live_topic:
                self.live, self.live_rx = None, 0
            self.live_topic = live
            self.mqtt.unsubscribe_all()
            for t in want:
                self.mqtt.subscribe(t)
            if live:
                self.mqtt.subscribe(live)
            # Werte vom Miniserver und Werte, deren Topic gleich geblieben ist, behalten
            self.ext = {k: v for k, v in self.ext.items()
                        if k in self.lox_keys or want.get(self.ext_src.get(k)) == k}

    def on_mqtt_connect(self, client):
        client.publish("%s/status" % self.topic, "online", retain=True)
        self.published = {}

    def on_mqtt_message(self, topic, payload):
        if topic == self.live_topic:
            try:
                d = json.loads(payload.decode("utf-8", "replace"))
            except ValueError:
                return
            if isinstance(d, dict) and isinstance(d.get("grid"), dict):
                self.live, self.live_rx = d, time.time()
                self.live_count += 1
            return
        key = self.ext_topics.get(topic)
        if key:
            v = to_float(payload)
            if v is not None:
                self.ext[key] = (v, time.time())
                self.ext_src[key] = topic

    def ext_value(self, key):
        if key in self.lox_keys:
            # direkt abgefragte Werte werden zyklisch erneuert – fehlen sie, ist die Abfrage gestört
            max_age = max(30.0, 6 * self.lox.interval)
        else:
            try:
                max_age = max(1.0, min(168.0, float(self.cfg["external"].get("timeout_h", 48)))) * 3600
            except (TypeError, ValueError):
                max_age = 48 * 3600
        v = self.ext.get(key)
        if v and time.time() - v[1] <= max_age:
            return v[0]
        return None

    def live_data(self, now):
        if self.live and now - self.live_rx <= 10:
            return self.live
        return None

    # ------------------------------------------------------------ Berechnung
    def read_grid(self, now):
        """(Bezug W, Einspeisung W, Zähler Bezug kWh, Zähler Einspeisung kWh) oder None."""
        gc = self.cfg["grid"]
        if gc.get("source", "smashm2") == "smashm2":
            lv = self.live_data(now)
            if not lv:
                return None
            g = lv.get("grid") or {}
            gi, ge = to_float(g.get("import")), to_float(g.get("export"))
            if gi is None or ge is None:
                p = to_float(g.get("power"))
                if p is None:
                    return None
                gi, ge = max(0.0, p), max(0.0, -p)
            return gi, ge, to_float(g.get("energy_import")), to_float(g.get("energy_export"))
        v = self.ext_value("grid_power")
        if v is None:
            return None
        v *= num_cfg(gc.get("factor"))
        if gc.get("power_positive", "import") == "export":
            v = -v
        return max(0.0, v), max(0.0, -v), None, None

    def read_pv_meter(self, now):
        pc = self.cfg["pv"]
        lv = self.live_data(now)
        m = ((lv or {}).get("meters") or {}).get(str(pc.get("meter_serial") or ""))
        if not m:
            return None, None
        exp = pc.get("meter_direction", "export") == "export"
        p = to_float(m.get("export" if exp else "import"))
        e = to_float(m.get("energy_export" if exp else "energy_import"))
        return p, e

    def compute(self):
        now = time.time()
        flow = self.calc_flow(now)
        if flow["valid"]:
            self.update_daily(flow, now)
            flow["today"] = self.today_values(flow)
            self.update_history(flow, now)
        self.flow = flow
        return flow

    def calc_flow(self, now):
        g = self.read_grid(now)
        flow = {"valid": bool(g), "ts": now if g else None}
        if not g:
            return flow
        gi, ge, flow["_e_import"], flow["_e_export"] = g
        flow["grid"] = {"import": round(gi, 1), "export": round(ge, 1), "power": round(gi - ge, 1)}

        pv = None
        pvc = self.cfg["pv"]
        flow["_pv_counter"] = None
        if pvc["source"] == "meter":
            pv, flow["_pv_counter"] = self.read_pv_meter(now)
        elif pvc["source"] in ("mqtt", "loxone"):
            v = self.ext_value("pv")
            if v is not None:
                pv = max(0.0, v * num_cfg(pvc.get("factor")))

        bat = soc = None
        bc = self.cfg["battery"]
        if bc["source"] in ("mqtt", "loxone"):
            bat = self.ext_value("bat_power")
            if bat is not None:
                bat *= num_cfg(bc.get("factor"))
                if bc.get("power_positive") == "charge":
                    bat = -bat
            soc = self.ext_value("bat_soc")
        flow["pv"] = round(pv, 1) if pv is not None else None
        flow["battery"] = round(bat, 1) if bat is not None else None   # + Entladen / - Laden
        flow["soc"] = int(round(max(0.0, min(100.0, soc)))) if soc is not None else None

        # Bidirektionale Wallbox: + lädt das Fahrzeug / - speist aus dem Fahrzeug zurück (V2H/V2G)
        wb = wsoc = None
        wc = self.cfg["wallbox"]
        if wc.get("source") in ("mqtt", "loxone"):
            wb = self.ext_value("wb_power")
            if wb is not None:
                wb *= num_cfg(wc.get("factor"))
                if wc.get("power_positive", "charge") == "discharge":
                    wb = -wb
            wsoc = self.ext_value("wb_soc")
        flow["wallbox"] = round(wb, 1) if wb is not None else None
        flow["wallbox_soc"] = int(round(max(0.0, min(100.0, wsoc)))) if wsoc is not None else None

        hp = None
        hc = self.cfg["heatpump"]
        if hc.get("source") in ("mqtt", "loxone"):
            hp = self.ext_value("hp_power")
            if hp is not None:
                hp = max(0.0, hp * num_cfg(hc.get("factor")))
        flow["heatpump"] = round(hp, 1) if hp is not None else None

        # Haus = Verbrauch ohne Wallbox und Wärmepumpe (beide sind eigene Knoten).
        # PV eingerichtet, aber (noch) kein Wert – z. B. nach einem Neustart, solange Loxone nachts unverändert
        # 0 W hat und deshalb nichts sendet: mit 0 W rechnen. Tagsüber gilt die Annahme höchstens Sekunden.
        pv_calc = pv if pv is not None else (0.0 if pvc["source"] != "none" else None)
        house = None
        if pv_calc is not None:
            house = gi - ge + pv_calc + (bat or 0.0) - (wb or 0.0) - (hp or 0.0)
        elif ge < 50.0:
            # ohne PV-Quelle nur bei höchstens kleiner Einspeisung (Nachregeln des Speichers)
            house = gi - ge + (bat or 0.0) - (wb or 0.0) - (hp or 0.0)
        flow["house"] = round(max(0.0, house), 1) if house is not None else None

        aut = selfc = None
        if flow["house"] is not None:
            load = flow["house"] + max(0.0, wb or 0.0) + (hp or 0.0)   # Fahrzeug laden und Wärmepumpe zählen als Verbrauch
            aut = max(0.0, min(100.0, (load - gi) / load * 100)) if load > 1 else 100.0
        if pv and pv > 1:
            selfc = max(0.0, min(100.0, (pv - ge) / pv * 100))
        flow["autarky"] = round(aut, 1) if aut is not None else None
        flow["selfconsumption"] = round(selfc, 1) if selfc is not None else None
        return flow

    def update_daily(self, flow, now):
        today = datetime.now().strftime("%Y-%m-%d")
        d = self.daily
        if d.get("date") != today:
            if d.get("date"):
                y = self.today_values(flow, final=True)
                d = {"yesterday": y}
            else:
                d = {}
            d.update({"date": today, "imp_kwh": 0.0, "exp_kwh": 0.0, "pv_kwh": 0.0, "house_kwh": 0.0,
                      "wb_chg_kwh": 0.0, "wb_dis_kwh": 0.0, "hp_kwh": 0.0})
            if flow.get("_e_import") is not None:
                d["import"], d["export"] = flow["_e_import"], flow["_e_export"]
            if flow.get("_pv_counter") is not None:
                d["pv_counter"] = flow["_pv_counter"]
            self.daily = d
            self.persist(force=True)
        # Zählerstände erst im Laufe des Tages verfügbar (z. B. Quelle gewechselt): an Integration anschließen
        if flow.get("_e_import") is not None and "import" not in d:
            d["import"] = flow["_e_import"] - d.get("imp_kwh", 0.0)
            d["export"] = flow["_e_export"] - d.get("exp_kwh", 0.0)
        if flow.get("_pv_counter") is not None and "pv_counter" not in d:
            d["pv_counter"] = flow["_pv_counter"] - d.get("pv_kwh", 0.0)
        if self.last_integ:
            dt = now - self.last_integ
            if 0 < dt <= 10:
                k = dt / 3600000.0
                d["imp_kwh"] = d.get("imp_kwh", 0.0) + flow["grid"]["import"] * k
                d["exp_kwh"] = d.get("exp_kwh", 0.0) + flow["grid"]["export"] * k
                if flow.get("pv") is not None:
                    d["pv_kwh"] = d.get("pv_kwh", 0.0) + flow["pv"] * k
                if flow.get("house") is not None:
                    d["house_kwh"] = d.get("house_kwh", 0.0) + flow["house"] * k
                wb = flow.get("wallbox")
                if wb is not None:
                    kk = "wb_chg_kwh" if wb > 0 else "wb_dis_kwh"
                    d[kk] = d.get(kk, 0.0) + abs(wb) * k
                if flow.get("heatpump") is not None:
                    d["hp_kwh"] = d.get("hp_kwh", 0.0) + flow["heatpump"] * k
        self.last_integ = now

    def today_values(self, flow, final=False):
        d = self.daily
        if flow.get("_e_import") is not None and "import" in d:
            ei = flow["_e_import"] - d["import"]
            ee = flow["_e_export"] - d["export"]
        else:
            ei, ee = d.get("imp_kwh", 0.0), d.get("exp_kwh", 0.0)
        out = {"energy_import": round(max(0.0, ei), 3), "energy_export": round(max(0.0, ee), 3),
               "house_energy": round(d.get("house_kwh", 0.0), 3)}
        pvc = self.cfg["pv"]
        pv_kwh = None
        if pvc["source"] == "meter" and flow.get("_pv_counter") is not None and "pv_counter" in d:
            pv_kwh = flow["_pv_counter"] - d["pv_counter"]
        elif pvc["source"] != "none":
            pv_kwh = d.get("pv_kwh", 0.0)
        out["pv_energy"] = round(max(0.0, pv_kwh), 3) if pv_kwh is not None else None
        if self.cfg["wallbox"].get("source", "none") != "none":
            out["wallbox_charge_energy"] = round(d.get("wb_chg_kwh", 0.0), 3)
            out["wallbox_discharge_energy"] = round(d.get("wb_dis_kwh", 0.0), 3)
        if self.cfg["heatpump"].get("source", "none") != "none":
            out["heatpump_energy"] = round(d.get("hp_kwh", 0.0), 3)
        # Tageskennzahlen aus Energien – ruhiger als Momentanwerte
        lk = out["house_energy"] + d.get("wb_chg_kwh", 0.0) + d.get("hp_kwh", 0.0)
        out["autarky"] = round(max(0.0, min(100.0, (lk - out["energy_import"]) / lk * 100)), 1) if lk > 0.01 else None
        pk = out["pv_energy"]
        out["selfconsumption"] = (round(max(0.0, min(100.0, (pk - out["energy_export"]) / pk * 100)), 1)
                                  if pk is not None and pk > 0.01 else None)
        if final:
            out["date"] = d.get("date")
        return out

    def update_history(self, flow, now):
        minute = int(now // 60) * 60
        acc = self.min_acc
        if acc and acc["t"] != minute:
            def avg(k):
                return round(acc[k] / acc["c" + k], 1) if acc["c" + k] else None
            if acc["n"]:
                self.history.append([acc["t"], avg("g"), avg("p"), avg("h"), avg("b"), avg("w"), avg("x")])
                cutoff = now - 86400
                while self.history and self.history[0][0] < cutoff:
                    self.history.pop(0)
                try:
                    atomic_write_json(os.path.join(self.runtime, "history.json"), self.history)
                except OSError as e:
                    log.warning("history.json: %s", e)
            acc = None
        if not acc:
            acc = {"t": minute, "n": 0}
            for k in "gphbwx":
                acc[k] = 0.0
                acc["c" + k] = 0
        acc["n"] += 1
        for k, v in (("g", flow["grid"]["power"]), ("p", flow.get("pv")), ("h", flow.get("house")),
                     ("b", flow.get("battery")), ("w", flow.get("wallbox")), ("x", flow.get("heatpump"))):
            if v is not None:
                acc[k] += v
                acc["c" + k] += 1
        self.min_acc = acc

    def persist(self, force=False):
        if not force and time.time() - self.last_persist < 600:
            return
        self.last_persist = time.time()
        try:
            atomic_write_json(os.path.join(self.datadir, "daily.json"), self.daily)
            atomic_write_json(os.path.join(self.datadir, "history.json"), self.history)
            atomic_write_json(os.path.join(self.datadir, "ext.json"),
                              {k: [v[0], v[1], self.ext_src[k]] for k, v in self.ext.items()
                               if k not in self.lox_keys and k in self.ext_src})
        except OSError as e:
            log.warning("Persistieren fehlgeschlagen: %s", e)

    # ------------------------------------------------------------ Veröffentlichen
    @staticmethod
    def rel_topics(flow):
        """Werte mit relativen Topics (ohne Basis)."""
        if not flow.get("valid"):
            return {}
        out = {"grid/power": flow["grid"]["power"], "grid/import": flow["grid"]["import"],
               "grid/export": flow["grid"]["export"]}
        if flow.get("pv") is not None:
            out["pv/power"] = flow["pv"]
        if flow.get("battery") is not None:
            out["battery/power"] = flow["battery"]
            out["battery/charge"] = round(max(0.0, -flow["battery"]), 1)
            out["battery/discharge"] = round(max(0.0, flow["battery"]), 1)
        if flow.get("soc") is not None:
            out["battery/soc"] = flow["soc"]
        if flow.get("wallbox") is not None:
            out["wallbox/power"] = flow["wallbox"]
            out["wallbox/charge"] = round(max(0.0, flow["wallbox"]), 1)
            out["wallbox/discharge"] = round(max(0.0, -flow["wallbox"]), 1)
        if flow.get("wallbox_soc") is not None:
            out["wallbox/soc"] = flow["wallbox_soc"]
        if flow.get("heatpump") is not None:
            out["heatpump/power"] = flow["heatpump"]
        if flow.get("house") is not None:
            out["house/power"] = flow["house"]
        if flow.get("autarky") is not None:
            out["kpi/autarky"] = flow["autarky"]
        if flow.get("selfconsumption") is not None:
            out["kpi/selfconsumption"] = flow["selfconsumption"]
        for k, v in (flow.get("today") or {}).items():
            if v is not None and k != "date":
                out["today/" + k] = v
        return out

    AVG_LEAVES = {"power", "import", "export", "charge", "discharge"}

    @property
    def throttle(self):
        try:
            return max(2, min(10, int(self.cfg["publish"].get("throttle") or 5)))
        except (TypeError, ValueError):
            return 5

    @classmethod
    def aggregate(cls, samples):
        out, keys = {}, []
        for smp in samples:
            for k in smp:
                if k not in out:
                    keys.append(k)
                    out[k] = None
        for k in keys:
            vals = [smp[k] for smp in samples if k in smp]
            leaf = k.rsplit("/", 1)[-1]
            if (k.split("/")[0] != "today" and leaf in cls.AVG_LEAVES
                    and all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in vals)):
                out[k] = round(sum(vals) / len(vals), 1)
            else:
                out[k] = vals[-1]
        # Kennzahlen aus den gemittelten Leistungen neu berechnen
        gi, ge, house, pv = out.get("grid/import"), out.get("grid/export"), out.get("house/power"), out.get("pv/power")
        load = (house or 0.0) + (out.get("wallbox/charge") or 0.0) + (out.get("heatpump/power") or 0.0)
        if "kpi/autarky" in out and house is not None and gi is not None:
            out["kpi/autarky"] = round(max(0.0, min(100.0, (load - gi) / load * 100)), 1) if load > 1 else 100.0
        if "kpi/selfconsumption" in out and pv and ge is not None:
            out["kpi/selfconsumption"] = round(max(0.0, min(100.0, (pv - ge) / pv * 100)), 1)
        return out

    def collect(self, now):
        rel = self.rel_topics(self.flow)
        if not rel:
            return
        self.acc.append(rel)
        if len(self.acc) >= self.throttle:
            agg = self.aggregate(self.acc)
            self.acc = []
            self.publish_topics(agg, now)

    def full_topics(self, rel):
        out = {"%s/%s" % (self.topic, k): v for k, v in rel.items()}
        c = self.compat
        if c:
            for k, v in rel.items():
                if k in OWN_ONLY:
                    continue
                if k.startswith("today/") and k[6:] not in COMPAT_TODAY:
                    continue
                out["%s/%s" % (c, k)] = v
        return out

    def publish_topics(self, rel, now):
        topics = self.full_topics(rel)
        self.last_pub = now
        self.last_topics = topics
        if not self.cfg.get("enabled", True) or not self.mqtt or not self.mqtt.connected:
            return
        retain = bool(self.cfg["mqtt"].get("retain", True))
        full = now - self.last_full_pub > 300 or not self.cfg["publish"].get("only_changed", True)
        if full:
            self.last_full_pub = now
        for tp, v in topics.items():
            s = fmt(v)
            if not full and self.published.get(tp) == s:
                continue
            if self.mqtt.publish(tp, s, retain=retain):
                self.published[tp] = s
        if full or now - self.last_lastupdate >= 60:
            if self.mqtt.publish(self.topic + "/info/lastupdate", str(int(now)), retain=retain):
                self.last_lastupdate = now

    # ------------------------------------------------------------ Status
    def visu_colors(self):
        out = dict(COLORS)
        for k, v in ((self.cfg.get("visu") or {}).get("colors") or {}).items():
            if k in out and isinstance(v, str) and re.match(r"^#[0-9a-fA-F]{6}$", v):
                out[k] = v.lower()
        return out

    def kiosk_cfg(self):
        k = deep_merge(DEFAULT_CONFIG["visu"]["kiosk"], (self.cfg.get("visu") or {}).get("kiosk") or {})
        tm = re.compile(r"^([01]?\d|2[0-3]):[0-5]\d$")
        return {"lite": k.get("lite") if k.get("lite") in ("auto", "on", "off") else "auto",
                "night": bool(k.get("night")),
                "night_from": k["night_from"] if tm.match(str(k.get("night_from"))) else "22:00",
                "night_to": k["night_to"] if tm.match(str(k.get("night_to"))) else "06:00",
                "night_level": self._level(k.get("night_level")),
                "shift": bool(k.get("shift", True)),
                # Signal zum Abdunkeln: None = keins (Zeitplan gilt), 1 = dunkel, 0 = hell
                "dim": self.dim_signal()}

    def dim_signal(self):
        if self.cfg.get("dim", {}).get("source", "none") not in ("mqtt", "loxone"):
            return None
        v = self.ext_value("dim")
        return None if v is None else (1 if v >= 0.5 else 0)

    @staticmethod
    def _level(v):
        try:
            return max(0, min(100, int(float(v))))
        except (TypeError, ValueError):
            return 15

    def warnings(self, now):
        w = []
        fv = self.flow.get("valid")
        gs = self.cfg["grid"].get("source", "smashm2")
        sm = self.smashm2
        uses_live = gs == "smashm2" or self.cfg["pv"]["source"] == "meter"
        if uses_live and not self.live_data(now):
            if not sm:
                w.append("smashm2_missing")
            elif version_tuple(sm["version"]) < (2, 0, 0):
                w.append("smashm2_old")
            else:
                w.append("live_missing")
        elif not fv:
            w.append("grid_missing")
        if fv:
            for sec, key in (("pv", "pv"), ("battery", "battery"), ("wallbox", "wallbox"), ("heatpump", "heatpump")):
                if self.cfg[sec].get("source", "none") != "none" and self.flow.get(key) is None:
                    w.append(sec + "_missing")
        if self.compat and sm and version_tuple(sm["version"]) < (2, 0, 0) and sm["age"] < 60:
            w.append("compat_conflict")
        return w

    def write_state(self):
        now = time.time()
        if now - self.last_sm_check > 30:
            self.last_sm_check = now
            self.smashm2 = smashm2_info()
        lv = self.live_data(now) or {}
        meters = []
        for sn, m in sorted((lv.get("meters") or {}).items()):
            meters.append({"serial": sn, "name": m.get("name", ""), "import": m.get("import"), "export": m.get("export")})
        flow = {k: v for k, v in self.flow.items() if not k.startswith("_")}
        st = {
            "ts": now,
            "version": VERSION,
            "daemon": {"pid": os.getpid(), "started": self.started},
            "flow": flow,
            "grid": {"source": self.cfg["grid"].get("source", "smashm2"),
                     "live_topic": self.live_topic, "live_age": round(now - self.live_rx, 1) if self.live_rx else None,
                     "live_count": self.live_count,
                     "device": lv.get("device"), "serial": lv.get("serial")},
            "meters": meters,
            "smashm2": self.smashm2,
            "mqtt": {"connected": bool(self.mqtt and self.mqtt.connected),
                     "host": self.mqtt.host if self.mqtt else None,
                     "port": self.mqtt.port if self.mqtt else None,
                     "error": self.mqtt.last_error if self.mqtt else "",
                     "published": self.mqtt.published if self.mqtt else 0,
                     "topic": self.topic, "compat": self.compat},
            "topics": self.last_topics,
            "publish": {"throttle": self.throttle, "collected": len(self.acc), "last": self.last_pub},
            "warnings": self.warnings(now),
            "visu": {"max_power": self.cfg["visu"].get("max_power", 10000), "colors": self.visu_colors(),
                     "kiosk": self.kiosk_cfg()},
            "config": {k: self.cfg[k].get("source", "none") for k in ("grid", "pv", "battery", "wallbox", "heatpump")},
            "loxone": {"active": bool(self.lox_keys), "miniserver": self.lox.ms_name,
                       "error": self.lox.error, "last_ok": self.lox.last_ok},
            "imported": self.cfg.get("_imported"),
        }
        try:
            atomic_write_json(os.path.join(self.runtime, "state.json"), st)
        except OSError as e:
            log.warning("state.json: %s", e)

    # ------------------------------------------------------------ Hauptschleife
    def run(self):
        self.load_config(force=True)
        self.ensure_mqtt()
        last_cfg_check = 0
        next_tick = time.time()
        while not self.stop_ev.is_set():
            now = time.time()
            if now - last_cfg_check >= 2:
                last_cfg_check = now
                if now - self.last_loglevel_check > 30:
                    self.last_loglevel_check = now
                    apply_loglevel(loxberry_loglevel())
                if self.load_config():
                    self.ensure_mqtt()
            if now >= next_tick:
                next_tick = max(next_tick + 1.0, now + 0.5)
                self.compute()
                self.collect(now)
                self.write_state()
                self.persist()
            self.stop_ev.wait(max(0.05, min(0.5, next_tick - time.time())))
        self.shutdown()

    def shutdown(self):
        log.info("Beende energyflow")
        self.persist(force=True)
        self.lox.stop()
        if self.mqtt:
            self.mqtt.publish(self.topic + "/status", "offline", retain=True)
            time.sleep(0.2)
            self.mqtt.stop()


def main():
    ap = argparse.ArgumentParser(description="Energiefluss für LoxBerry")
    ap.add_argument("--config", default=os.path.join(LBPCONFIG, "energyflow.json"))
    ap.add_argument("--runtime", default="/dev/shm/energyflow")
    ap.add_argument("--data", default=LBPDATA)
    ap.add_argument("--log", default=os.path.join(LBPLOG, "daemon.log"))
    ap.add_argument("--foreground", action="store_true", help="zusätzlich auf stdout loggen")
    args = ap.parse_args()

    os.makedirs(args.runtime, exist_ok=True)
    root = logging.getLogger()
    apply_loglevel(loxberry_loglevel())
    lbh = None
    try:
        os.makedirs(os.path.dirname(os.path.abspath(args.log)), exist_ok=True)
        lbh = LoxBerryLogHandler(args.log)
        root.addHandler(lbh)
        with open(os.path.join(args.runtime, "logfile"), "w") as f:
            f.write(os.path.abspath(args.log))
    except OSError as e:
        print("Logdatei nicht beschreibbar: %s" % e, file=sys.stderr)
    if args.foreground or not root.handlers:
        sh = logging.StreamHandler(sys.stdout)
        sh.setFormatter(logging.Formatter("%(asctime)s <%(levelname)s> %(message)s", "%H:%M:%S"))
        root.addHandler(sh)

    pidfile = os.path.join(args.runtime, "energyflow.pid")
    pf = open(pidfile, "a+")
    try:
        fcntl.flock(pf, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        log.error("energyflow läuft bereits")
        sys.exit(1)
    pf.seek(0)
    pf.truncate()
    pf.write(str(os.getpid()))
    pf.flush()

    if not os.path.exists(args.config):
        try:
            import_from_smashm2(args.config, args.data)
        except (OSError, ValueError, TypeError) as e:
            log.warning("Übernahme aus smashm2 fehlgeschlagen: %s", e)

    d = Daemon(args)

    def _sig(_s, _f):
        d.stop_ev.set()
    signal.signal(signal.SIGTERM, _sig)
    signal.signal(signal.SIGINT, _sig)
    log.log(OK, "energyflow %s gestartet (PID %d)" % (VERSION, os.getpid()))
    try:
        d.run()
    except Exception:
        log.critical("Unerwarteter Fehler – Daemon beendet", exc_info=True)
        raise
    finally:
        try:
            os.unlink(pidfile)
        except OSError:
            pass
        if lbh:
            lbh.end()


if __name__ == "__main__":
    main()
