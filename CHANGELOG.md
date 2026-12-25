# Änderungen

## 1.1.0 – 18.12.2026
- **Abdunkeln über Loxone:** Die Wandanzeige lässt sich über ein MQTT-Topic oder einen Loxone-Wert abdunkeln (1 = dunkel, 0 = hell),
  z. B. gesteuert über Präsenz. Das Signal hat Vorrang vor dem Zeitplan; ohne gültigen Wert gilt der Zeitplan. Antippen weckt weiterhin für eine Minute.
- Abdunkeln und Aufhellen werden weich überblendet.
- **Pixelverschiebung:** Die Anzeige wandert alle 3 Minuten unmerklich um wenige Pixel und verhindert so Nachbilder im Dauerbetrieb (abschaltbar).

## 1.0.0 – 18.12.2026
Erste Version. Der Energiefluss war bis smashm2 1.2 Teil von smashm2 und ist jetzt ein eigenes Plugin.

- Animierter Energiefluss für Netz, Photovoltaik, Heimspeicher, bidirektionale Wallbox, Wärmepumpe und Haus mit anteiliger
  Verteilung im Verteiler, Punktgröße nach Leistung und gedämpften Ringen.
- Quellen: Netz über das Live-Topic von smashm2 (ab 2.0), ein MQTT-Topic oder einen Loxone-Wert; PV, Speicher, Wallbox und
  Wärmepumpe über MQTT-Topics oder Loxone-Werte, PV auch über einen zweiten SMA Energy Meter.
- Hausverbrauch, Autarkie, Eigenverbrauch, Tagesenergien und 24-h-Verlauf; Veröffentlichung per MQTT unter `energyflow/…`.
- Übernahme beim ersten Start aus smashm2 1.x: Einstellungen, Tageswerte, Verlauf und letzte Werte. Auf Wunsch weiterhin
  Veröffentlichung unter den bisherigen Topics `smashm2/…` – vorhandene Eingänge in Loxone bleiben gültig.
- Vollbild-Ansicht für Wand-Tablets, auch ohne Login: läuft auf alten iPads ab iOS 9, Uhrzeit und Kennzahlen, quer und hoch,
  sparsame Darstellung (automatisch auf älteren Geräten), Nachtmodus mit Aufwecken per Antippen, automatische Wiederverbindung.
- Farben einstellbar, Einstellungen sichern & laden (auch Sicherungen aus smashm2 1.x).
