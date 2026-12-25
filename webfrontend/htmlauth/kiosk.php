<?php
// Vollbild-Ansicht mit LoxBerry-Login
require_once __DIR__ . "/common.php";
$ef_assets = (bool)stream_resolve_include_path("loxberry_system.php") ? "/plugins/energyflow/assets" : (getenv("EF_ASSETS") ?: "../html/assets");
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
<link rel="apple-touch-icon" href="<?= h($ef_assets) ?>/apple-touch-icon.png">
<link rel="icon" type="image/png" href="<?= h($ef_assets) ?>/apple-touch-icon.png">
<title>Energiefluss</title>
<link rel="stylesheet" href="<?= h($ef_assets) ?>/modern.css?v=1.2.0">
</head><body>
<div id="ef-app"></div>
<script>
// Kann der Browser die Datei nicht ausführen: klassische Ansicht. War nur das Netz weg: neu versuchen.
function efStart() {
  if (!window.EFMODERN) { location.replace("?view=classic"); return; }
  EFMODERN.init({state: "ajax.php?action=state", history: "ajax.php?action=history"});
}
function efRetry() { setTimeout(function () { location.reload(); }, 10000); }
</script>
<script src="<?= h($ef_assets) ?>/modern.js?v=1.2.0" onload="efStart()" onerror="efRetry()"></script>
</body></html>
<?php exit; endif; ?><!DOCTYPE html>
<html lang="de" class="ef-full"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Energiefluss">
<link rel="apple-touch-icon" href="<?= h($ef_assets) ?>/apple-touch-icon.png">
<title>Energiefluss</title>
<link rel="stylesheet" href="<?= h($ef_assets) ?>/energyflow.css?v=1.2.0">
<?php if ($ef_view === "auto"): ?><script>
// Aktuelle Browser (Safari/iOS ab 15.4) wechseln zur modernen Ansicht, alle anderen bleiben hier
try { if (window.CSS && CSS.supports && CSS.supports("height", "100dvh") && window.ResizeObserver) location.replace("?view=modern"); } catch (e) {}
</script><?php endif; ?>
</head><body>
<div id="ef-app"></div>
<script src="<?= h($ef_assets) ?>/energyflow.js?v=1.2.0"></script>
<script>ENERGYFLOW.init({kiosk: true, state: "ajax.php?action=state", lite: <?= $ef_lite ?>});</script>
</body></html>
