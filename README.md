# energyflow – Energiefluss für LoxBerry

Zeigt den Energiefluss im Haus als animierte Grafik: **Netz, Photovoltaik, Heimspeicher, Wallbox, Wärmepumpe und Haus**.
Die Werte kommen aus beliebigen MQTT-Topics, direkt vom Loxone Miniserver oder, für das Netz, vom
SMA Sunny Home Manager 2.0 über das Plugin [smashm2](https://github.com/Hofmanju/LoxBerry-Plugin-smashm2).
Gedacht auch als **Vollbild-Anzeige an der Wand** – läuft auf alten iPads ab iOS 9.

![Energiefluss](docs/screenshots/energiefluss.png)

## Was es kann

- **Animierter Energiefluss:** Alle Quellen fließen im Verteiler in der Mitte zusammen. Jeder Verbraucher bekommt sie im
  Verhältnis ihrer Leistung: Liefern PV 3 kW und Netz 1 kW, kommen bei jedem Verbraucher 75 % PV und 25 % Netz an.
  Die Farbe der Punkte zeigt die Herkunft, die Ringe der Verbraucher die Anteile, die Größe der Punkte die Leistung.
- **Hausverbrauch, Autarkie, Eigenverbrauch** – momentan und als Tageswerte, dazu Tagesenergien und ein **24-h-Verlauf**.
- **Quellen frei wählbar:** jedes MQTT-Topic, jeder Loxone-Wert (direkt vom Miniserver), für das Netz das Live-Topic von
  smashm2, für PV auch ein zweiter SMA Energy Meter.
- **Vollbild für Wand-Tablets** mit Uhrzeit, Kennzahlen, Nachtmodus und sparsamer Darstellung für alte Geräte.
- **MQTT:** Haus, Kennzahlen und Tageswerte stehen wieder als Topics für Loxone bereit – auf Wunsch unter den bisherigen
  Namen von smashm2 (`smashm2/house/power` usw.).
- **Farben einstellbar**, Einstellungen sichern & laden.

| iPad quer | iPad hoch |
|---|---|
| ![iPad quer](docs/screenshots/ipad-quer.png) | ![iPad hoch](docs/screenshots/ipad-hoch.png) |

## Installation & Updates

1. Das ZIP des aktuellen Releases herunterladen: <https://github.com/Hofmanju/LoxBerry-Plugin-energyflow/releases/latest>
2. In LoxBerry unter **Plugin-Verwaltung** das ZIP installieren.
3. Plugin öffnen. Wer smashm2 bis Version 1.2 genutzt hat, findet seine Einstellungen schon übernommen (siehe unten).

Voraussetzung: LoxBerry ab 3.0 mit dem eingebauten MQTT Gateway. Für das Netz über den Home Manager: smashm2 ab 2.0.

> **Hinweis:** smashm2 2.0 ist noch nicht veröffentlicht und folgt. Bis dahin unter Einstellungen → Netz ein MQTT-Topic oder
> einen Loxone-Wert als Quelle wählen; mit smashm2 1.x bleibt die Standardeinstellung ohne Netzwerte.

Das Plugin unterstützt **automatische Updates**.

## Umstieg von smashm2 1.x

Bis smashm2 1.2 war der Energiefluss Teil von smashm2. energyflow übernimmt beim **ersten Start** automatisch:

- die Quellen für PV, Speicher, Wallbox und Wärmepumpe (MQTT-Topics, Loxone-Werte, PV-Zähler), Miniserver und Abfrageintervall,
- Skalierung, Farben und die Freigabe der Ansicht ohne Login,
- MQTT-Zugangsdaten, Drosselung, das Basis-Topic von smashm2,
- die Tageswerte von heute, den 24-h-Verlauf und die zuletzt empfangenen Werte.

Waren in smashm2 Energiefluss-Quellen eingerichtet, schaltet energyflow außerdem **„Zusätzlich unter den bisherigen
smashm2-Topics veröffentlichen“** ein. Dann erscheinen `smashm2/pv/power`, `smashm2/house/power`, `smashm2/kpi/autarky`,
`smashm2/today/pv_energy` usw. weiter wie bisher und werden an den Miniserver weitergeleitet – **in Loxone ist nichts zu ändern**.

Empfohlene Reihenfolge: erst energyflow installieren, dann smashm2 auf 2.0 aktualisieren. Solange noch smashm2 1.x läuft,
hat energyflow keine Netzwerte und weist darauf hin. Eine Sicherung aus smashm2 1.x (`.json`) lässt sich unter
Einstellungen → „Einstellungen sichern & laden“ auch nachträglich einspielen.

## Quellen

| Knoten | Quellen | Hinweise |
|---|---|---|
| **Netz** | smashm2 (Live-Topic), MQTT-Topic, Loxone-Wert | Pflicht. Vorzeichen und Faktor einstellbar. |
| **Photovoltaik** | MQTT-Topic, Loxone-Wert, SMA Energy Meter | Energy Meter: ein zweiter Zähler, den smashm2 im Live-Topic mitliefert. |
| **Heimspeicher** | MQTT-Topics, Loxone-Werte | Leistung (Vorzeichen wählbar) und Ladezustand. |
| **Wallbox** | MQTT-Topics, Loxone-Werte | bidirektional: + lädt, − speist zurück (V2H/V2G); Ladezustand des Fahrzeugs optional. |
| **Wärmepumpe** | MQTT-Topic, Loxone-Wert | nur Verbrauch. |

**Loxone-Wert:** energyflow liest den Wert selbst über `/jdev/sps/io/<Bezeichnung>` mit den Miniserver-Zugangsdaten aus
LoxBerry. Einzutragen ist nur die Bezeichnung (eindeutig im Projekt) oder die UUID, z. B. eines Merkers oder eines
Modbus-Eingangs.

**Werte per MQTT aus Loxone:** einen virtuellen Ausgang mit der Adresse `/dev/udp/<LoxBerry-IP>/<UDP-Port des MQTT Gateways>`
anlegen und darunter z. B. `loxone/pv/power <v>`. Loxone sendet nur bei Änderung; der letzte Wert gilt darum so lange,
wie unter „Gültigkeit von MQTT-Werten“ eingestellt (Standard 48 h), und überdauert auch einen Neustart.

**Berechnung:** Haus = Netzbezug − Einspeisung + PV + Speicher-Entladung − Speicher-Ladung − Wallbox − Wärmepumpe.
Laden des Fahrzeugs und Wärmepumpe zählen bei der Autarkie als Verbrauch.

## Moderne und klassische Ansicht

Unter `http://<LoxBerry>/plugins/energyflow/` wählt der Browser selbst die passende Ansicht:

| Ansicht | Geräte | fest vorgeben |
|---|---|---|
| modern | iPad, iPhone, Desktop mit aktuellem Browser (Safari/iOS ab 15.4) | `/plugins/energyflow/index.php?view=modern` |
| klassisch | ältere Geräte, z. B. iPad 3 mit iOS 9 | `/plugins/energyflow/index.php?view=classic` |

Die moderne Ansicht hat eigene Dateien (`assets/modern.js`, `assets/modern.css`); beide nutzen dieselbe Datenquelle.
Über den Knopf oben rechts lassen sich hell/dunkel und „Hängt an der Wand“ (Abdunkeln, Pixelverschiebung) je Gerät einstellen.

![Moderne Ansicht auf dem iPad](docs/screenshots/modern-ipad.png)

<img src="docs/screenshots/modern-iphone.png" alt="Moderne Ansicht auf dem iPhone" width="300">

## Wand-Tablet (auch altes iPad)

1. Einstellungen → Visualisierung → **„Ansicht ohne Login freigeben“** einschalten und speichern.
2. Auf dem Tablet `http://<LoxBerry>/plugins/energyflow/` öffnen. Auf dem iPad: **Teilen → Zum Home-Bildschirm** –
   von dort gestartet läuft die Anzeige im Vollbild ohne Safari-Leisten.
3. **Automatische Sperre → Nie** und am besten **Geführter Zugriff** (Bedienungshilfen) einschalten, Tablet am Netzteil lassen.

Die klassische Ansicht ist bewusst schlicht gebaut (ES5, kein CSS-Grid, keine CSS-Variablen) und läuft so auch mit Safari auf iOS 9.
Die **sparsame Darstellung** (ohne Leuchteffekt, 30 statt 60 Bilder pro Sekunde) schaltet sich auf älteren Geräten automatisch ein;
`?lite=1` bzw. `?lite=0` an der Adresse erzwingt sie. Der **Nachtmodus** dunkelt die Anzeige in einem einstellbaren Zeitraum ab,
Antippen weckt sie für eine Minute.
**Abdunkeln über Loxone:** Statt nach Uhrzeit kann Loxone die Anzeige über ein MQTT-Topic (z. B. `loxone/kiosk/dim`) oder einen
Loxone-Wert abdunkeln – 1 = dunkel, 0 = hell, etwa gesteuert über einen Präsenzmelder. Gegen Nachbilder wandert die Anzeige
alle 3 Minuten unmerklich um wenige Pixel. Tipp: die Helligkeit des iPads selbst niedrig einstellen – eine Webseite kann
die Hintergrundbeleuchtung nicht regeln, das Abdunkeln legt nur eine dunkle Fläche darüber. Die Seite verbindet sich nach WLAN-Aussetzern von selbst wieder und lädt sich alle
6 Stunden neu. Mit Login: `/admin/plugins/energyflow/kiosk.php`.

## MQTT-Topics (Basis `energyflow`)

| Topic | Inhalt |
|---|---|
| `energyflow/status` | `online` / `offline` (Last Will) |
| `energyflow/grid/power`, `grid/import`, `grid/export` | Netz in W (+ Bezug / − Einspeisung) |
| `energyflow/pv/power` | W |
| `energyflow/battery/power` (+ Entladen / − Laden), `charge`, `discharge`, `soc` | W, % |
| `energyflow/wallbox/power` (+ Laden / − Rückspeisen), `charge`, `discharge`, `soc` | W, % |
| `energyflow/heatpump/power` | W |
| `energyflow/house/power` | Hausverbrauch in W |
| `energyflow/kpi/autarky`, `kpi/selfconsumption` | % (Momentanwerte) |
| `energyflow/today/pv_energy`, `house_energy`, `energy_import`, `energy_export`, `heatpump_energy`, `wallbox_charge_energy`, `wallbox_discharge_energy` | kWh seit Mitternacht |
| `energyflow/today/autarky`, `today/selfconsumption` | % aus den Tagesenergien |
| `energyflow/info/lastupdate` | Unix-Zeit |

Mit „Zusätzlich unter den bisherigen smashm2-Topics veröffentlichen“ erscheinen PV, Speicher, Wallbox, Wärmepumpe, Haus,
Kennzahlen und die Tageswerte (außer Netzbezug/Einspeisung, die liefert smashm2 selbst) zusätzlich unter `smashm2/…`.

**Senden alle x Sekunden (2–10):** Leistungen werden über diese Zeit gemittelt, Kennzahlen aus den Mittelwerten berechnet.
Die Anzeige bleibt im Sekundentakt. **Weiterleitung an den Miniserver:** Kernwerte, alle oder keine eigenen Topics,
dazu die bisherigen smashm2-Topics, wenn eingeschaltet (Datei `mqtt_subscriptions.cfg`).

## Dateien

- Daemon: `bin/energyflow.py`, MQTT: `bin/minimqtt.py` (nur Python-Standardbibliothek)
- Steuerung: `bin/energyflow_ctl.sh start|stop|restart|status|check`. Ein Watchdog läuft alle 5 min per Cron.
- Laufzeitdaten: `/dev/shm/energyflow/`; Tageswerte und Verlauf im Datenordner des Plugins (bleiben bei Updates erhalten)
- Logging nach LoxBerry-Vorgabe (Paket `energyflow`, Name `daemon`), Loglevel in der Plugin-Verwaltung

### Neue Version veröffentlichen (für den Autor)

1. Versionsnummer in `plugin.cfg` und `release.cfg` (`VERSION`, `ARCHIVEURL`) erhöhen, `CHANGELOG.md` ergänzen.
2. Dateien ins Repository hochladen und auf GitHub ein Release mit dem Tag `v<version>` anlegen.

## Fragen & Fehler

Fehler und Wünsche bitte als [Issue auf GitHub](https://github.com/Hofmanju/LoxBerry-Plugin-energyflow/issues) melden.

## Autor & Lizenz

Jürgen Hofmann · MIT-Lizenz (siehe `LICENSE`) · <https://github.com/Hofmanju/LoxBerry-Plugin-energyflow>
