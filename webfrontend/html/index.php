<?php
// Öffentliche Vollbild-Ansicht für Wand-Tablets (nur wenn in den Einstellungen freigegeben).
// Bewusst schlicht gehalten: läuft auch mit Safari auf alten iPads (iOS 9).
require_once __DIR__ . "/public_common.php";
$ef_v = "1.1.0";
if (!ef_public_enabled()) {
    http_response_code(403);
    echo "<!DOCTYPE html><html lang='de'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Energiefluss</title></head>"
       . "<body style='font-family:-apple-system,Helvetica,Arial,sans-serif;background:#0b1220;color:#e6ebf5;padding:30px'>"
       . "<h2 style='font-weight:500'>Energiefluss</h2><p>Die Ansicht ohne Login ist ausgeschaltet.</p>"
       . "<p style='color:#93a0b8'>Einschalten im LoxBerry unter Plugins → Energiefluss → Einstellungen → Visualisierung → „Ansicht ohne Login“.</p></body></html>";
    exit;
}
$ef_lite = isset($_GET["lite"]) ? ($_GET["lite"] === "1" ? "true" : "false") : "null";
?><!DOCTYPE html>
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
</head><body>
<div id="ef-app"></div>
<script src="assets/energyflow.js?v=<?= $ef_v ?>"></script>
<script>ENERGYFLOW.init({kiosk: true, state: "data.php?what=state", lite: <?= $ef_lite ?>});</script>
</body></html>
