<?php
require_once __DIR__ . "/common.php";
header("Cache-Control: no-store");
$ef_action = $_REQUEST["action"] ?? "state";

function ef_out($data, $code = 200) {
    http_response_code($code);
    header("Content-Type: application/json; charset=utf-8");
    echo is_string($data) ? $data : json_encode($data);
    exit;
}

switch ($ef_action) {
    case "state":
        $f = "$EF_RUNTIME/state.json";
        $st = is_readable($f) ? (json_decode(file_get_contents($f), true) ?: []) : [];
        if (!$st) $st = ["ts" => 0, "flow" => ["valid" => false]];
        // Alter auf dem LoxBerry berechnen – unabhängig von der Uhr des Browsers
        $st["age"] = !empty($st["ts"]) ? round(microtime(true) - $st["ts"], 1) : null;
        ef_out($st);
    case "history":
        $f = "$EF_RUNTIME/history.json";
        ef_out(is_readable($f) ? file_get_contents($f) : "[]");
    case "log":
        $f = ef_current_logfile();
        $lines = $f ? file($f, FILE_IGNORE_NEW_LINES) : ["(noch kein Log vorhanden)"];
        header("Content-Type: text/plain; charset=utf-8");
        echo implode("\n", array_slice($lines, -300));
        exit;
}
if ($_SERVER["REQUEST_METHOD"] !== "POST" || !ef_check_token($_POST["token"] ?? "")) {
    ef_out(["ok" => false, "error" => "Ungültige Anfrage"], 403);
}
if ($ef_action === "restart") { ef_restart(); ef_out(["ok" => true]); }
ef_out(["ok" => false, "error" => "Unbekannte Aktion"], 400);
