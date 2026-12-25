<?php
// Vollbild-Ansicht mit LoxBerry-Login
require_once __DIR__ . "/common.php";
$ef_assets = (bool)stream_resolve_include_path("loxberry_system.php") ? "/plugins/energyflow/assets" : (getenv("EF_ASSETS") ?: "../html/assets");
$ef_lite = isset($_GET["lite"]) ? ($_GET["lite"] === "1" ? "true" : "false") : "null";
?><!DOCTYPE html>
<html lang="de" class="ef-full"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Energiefluss">
<link rel="apple-touch-icon" href="<?= h($ef_assets) ?>/apple-touch-icon.png">
<title>Energiefluss</title>
<link rel="stylesheet" href="<?= h($ef_assets) ?>/energyflow.css?v=1.1.0">
</head><body>
<div id="ef-app"></div>
<script src="<?= h($ef_assets) ?>/energyflow.js?v=1.1.0"></script>
<script>ENERGYFLOW.init({kiosk: true, state: "ajax.php?action=state", lite: <?= $ef_lite ?>});</script>
</body></html>
