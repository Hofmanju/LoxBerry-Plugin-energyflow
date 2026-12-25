<?php
// Datenquelle der öffentlichen Vollbild-Ansicht – liefert nur Messwerte, keine Einstellungen oder Zugangsdaten
require_once __DIR__ . "/public_common.php";
header("Cache-Control: no-store");
header("Content-Type: application/json; charset=utf-8");
if (!ef_public_enabled()) { http_response_code(403); echo '{"error":"disabled"}'; exit; }
$rt = getenv("EF_RUNTIME") ?: "/dev/shm/energyflow";
if (($_GET["what"] ?? "") === "history") {
    echo is_readable("$rt/history.json") ? file_get_contents("$rt/history.json") : "[]";
    exit;
}
$st = is_readable("$rt/state.json") ? (json_decode(file_get_contents("$rt/state.json"), true) ?: []) : [];
echo json_encode([
    "ts" => $st["ts"] ?? 0,
    "age" => !empty($st["ts"]) ? round(microtime(true) - $st["ts"], 1) : null,
    "flow" => $st["flow"] ?? ["valid" => false],
    "visu" => $st["visu"] ?? [],
    "config" => $st["config"] ?? [],
]);
