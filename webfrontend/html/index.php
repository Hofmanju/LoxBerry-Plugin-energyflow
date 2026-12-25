<?php
// Öffentliche Vollbild-Ansicht für Wand-Tablets (nur wenn in den Einstellungen freigegeben).
// Zwei Ansichten: modern (aktuelle Browser) und klassisch (bewusst schlicht, läuft auch mit Safari auf iOS 9).
require_once __DIR__ . "/public_common.php";
$ef_v = "1.2.0";
if (!ef_public_enabled()) {
    http_response_code(403);
    echo "<!DOCTYPE html><html lang='de'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Energiefluss</title></head>"
       . "<body style='font-family:-apple-system,Helvetica,Arial,sans-serif;background:#0b1220;color:#e6ebf5;padding:30px'>"
       . "<h2 style='font-weight:500'>Energiefluss</h2><p>Die Ansicht ohne Login ist ausgeschaltet.</p>"
       . "<p style='color:#93a0b8'>Einschalten im LoxBerry unter Plugins → Energiefluss → Einstellungen → Visualisierung → „Ansicht ohne Login“.</p></body></html>";
    exit;
}
$ef_lite = isset($_GET["lite"]) ? ($_GET["lite"] === "1" ? "true" : "false") : "null";
// Ansicht: ?view=modern | classic; ohne Angabe wählt der Browser (siehe Skript im Kopf). ?lite=… gehört zur klassischen Ansicht.
$ef_view = in_array($_GET["view"] ?? "", ["modern", "classic"], true) ? $_GET["view"] : (isset($_GET["lite"]) ? "classic" : "auto");
?><?php if ($ef_view === "modern"): ?><!DOCTYPE html>
<html lang="de" data-theme="dark"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Energiefluss">
<meta name="theme-color" content="#0c1720">
<link rel="apple-touch-icon" href="assets/apple-touch-icon.png">
<link rel="icon" type="image/png" href="assets/apple-touch-icon.png">
<title>Energiefluss</title>
<link rel="stylesheet" href="assets/modern.css?v=<?= $ef_v ?>">
</head><body>
<div id="ef-app"></div>
<script>
// Kann der Browser die Datei nicht ausführen: klassische Ansicht. War nur das Netz weg: neu versuchen.
function efStart() {
  if (!window.EFMODERN) { location.replace("?view=classic"); return; }
  EFMODERN.init({state: "data.php?what=state", history: "data.php?what=history"});
}
function efRetry() { setTimeout(function () { location.reload(); }, 10000); }
</script>
<script src="assets/modern.js?v=<?= $ef_v ?>" onload="efStart()" onerror="efRetry()"></script>
</body></html>
<?php exit; endif; ?><!DOCTYPE html>
<html lang="de" class="ef-full"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Energiefluss">
<meta name="theme-color" content="#0b1220">
<link rel="apple-touch-icon" href="assets/apple-touch-icon.png">
<link rel="icon" type="image/png" href="assets/apple-touch-icon.png">
<title>Energiefluss</title>
<link rel="stylesheet" href="assets/energyflow.css?v=<?= $ef_v ?>">
<?php if ($ef_view === "auto"): ?><script>
// Aktuelle Browser (Safari/iOS ab 15.4) wechseln zur modernen Ansicht, alle anderen bleiben hier
try { if (window.CSS && CSS.supports && CSS.supports("height", "100dvh") && window.ResizeObserver) location.replace("?view=modern"); } catch (e) {}
</script><?php endif; ?>
</head><body>
<div id="ef-app"></div>
<script src="assets/energyflow.js?v=<?= $ef_v ?>"></script>
<script>ENERGYFLOW.init({kiosk: true, state: "data.php?what=state", lite: <?= $ef_lite ?>});</script>
</body></html>
