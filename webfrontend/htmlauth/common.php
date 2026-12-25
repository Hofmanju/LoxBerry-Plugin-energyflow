<?php
// Gemeinsame Funktionen der energyflow-Weboberfläche
if (stream_resolve_include_path("loxberry_system.php")) {
    require_once "loxberry_system.php";
}
// Pfade aus loxberry_system.php; Platzhalter REPLACELB... setzt der LoxBerry-Installer ein
$EF_CFGDIR = isset($lbpconfigdir) ? $lbpconfigdir : (getenv("EF_CFGDIR") ?: "REPLACELBPCONFIGDIR");
$EF_BINDIR = isset($lbpbindir) ? $lbpbindir : (getenv("EF_BINDIR") ?: "REPLACELBPBINDIR");
$EF_LOGDIR = isset($lbplogdir) ? $lbplogdir : (getenv("EF_LOGDIR") ?: "REPLACELBPLOGDIR");
$EF_LBHOME = isset($lbhomedir) ? $lbhomedir : (getenv("LBHOMEDIR") ?: "REPLACELBHOMEDIR");
$EF_RUNTIME = getenv("EF_RUNTIME") ?: "/dev/shm/energyflow";
$EF_CFGFILE = "$EF_CFGDIR/energyflow.json";

// Farben: Schlüssel => [Standard, Bezeichnung]
function ef_color_defs() {
    return [
        "pv" => ["#f7b928", "Photovoltaik"], "imp" => ["#f26464", "Netzbezug"], "exp" => ["#2fcf7a", "Einspeisung"],
        "bat" => ["#35c6e8", "Heimspeicher"], "house" => ["#8b93ff", "Haus"], "wb" => ["#e07ce8", "Wallbox"],
        "hp" => ["#ff8c42", "Wärmepumpe"],
    ];
}
function ef_default_colors() {
    return array_map(function ($d) { return $d[0]; }, ef_color_defs());
}

function ef_defaults() {
    return [
        "enabled" => true,
        "mqtt" => ["topic" => "energyflow", "use_loxberry" => true, "host" => "localhost", "port" => 1883,
                   "user" => "", "pass" => "", "retain" => true, "forward" => "core", "compat_topic" => ""],
        "publish" => ["throttle" => 5, "only_changed" => true],
        "grid" => ["source" => "smashm2", "smashm2_topic" => "smashm2", "power_topic" => "", "power_io" => "",
                   "power_positive" => "import", "factor" => 1.0],
        "pv" => ["source" => "none", "topic" => "", "power_io" => "", "meter_serial" => "", "meter_direction" => "export", "factor" => 1.0],
        "battery" => ["source" => "none", "power_topic" => "", "soc_topic" => "", "power_io" => "", "soc_io" => "",
                      "power_positive" => "discharge", "factor" => 1.0],
        "wallbox" => ["source" => "none", "power_topic" => "", "soc_topic" => "", "power_io" => "", "soc_io" => "",
                      "power_positive" => "charge", "factor" => 1.0],
        "heatpump" => ["source" => "none", "power_topic" => "", "power_io" => "", "factor" => 1.0],
        "loxone" => ["miniserver" => "1", "interval" => 5],
        "external" => ["timeout_h" => 48],
        "visu" => ["public" => false, "max_power" => 10000, "colors" => ef_default_colors(),
                   "kiosk" => ["lite" => "auto", "night" => false, "night_from" => "22:00", "night_to" => "06:00", "night_level" => 15, "shift" => true]],
        "dim" => ["source" => "none", "topic" => "", "io" => ""],
    ];
}

// Gleiche Logik wie im Dienst (energyflow.py: subscription_lines)
function ef_subscription_lines($cfg) {
    $t = trim((string)($cfg["mqtt"]["topic"] ?? "energyflow"), "/") ?: "energyflow";
    $mode = $cfg["mqtt"]["forward"] ?? "core";
    $lines = [];
    if ($mode === "all") $lines[] = "$t/#";
    elseif ($mode === "core") {
        foreach (["grid/power", "pv/#", "battery/#", "wallbox/#", "heatpump/#", "house/#", "kpi/#", "today/#", "status"] as $x) $lines[] = "$t/$x";
    }
    $c = trim((string)($cfg["mqtt"]["compat_topic"] ?? ""), "/");
    if ($c !== "" && $c !== $t) {
        foreach (["pv/#", "battery/#", "wallbox/#", "heatpump/#", "house/#", "kpi/#"] as $x) $lines[] = "$c/$x";
        foreach (["pv_energy", "house_energy", "wallbox_charge_energy", "wallbox_discharge_energy", "heatpump_energy", "autarky", "selfconsumption"] as $x)
            $lines[] = "$c/today/$x";
    }
    return $lines;
}
function ef_write_subscriptions($cfg) {
    global $EF_CFGDIR;
    $f = "$EF_CFGDIR/mqtt_subscriptions.cfg";
    $s = implode("", array_map(function ($l) { return "$l\n"; }, ef_subscription_lines($cfg)));
    if (!is_readable($f) || file_get_contents($f) !== $s) @file_put_contents($f, $s);
}

function ef_merge($a, $b) {
    foreach ((array)$b as $k => $v) {
        if (is_array($v) && isset($a[$k]) && is_array($a[$k])) $a[$k] = ef_merge($a[$k], $v);
        else $a[$k] = $v;
    }
    return $a;
}

function ef_load_config() {
    global $EF_CFGFILE;
    $cfg = is_readable($EF_CFGFILE) ? (json_decode(file_get_contents($EF_CFGFILE), true) ?: []) : [];
    return ef_merge(ef_defaults(), $cfg);
}

function ef_save_config($cfg) {
    global $EF_CFGFILE, $EF_CFGDIR;
    if (!is_dir($EF_CFGDIR)) @mkdir($EF_CFGDIR, 0775, true);
    $tmp = $EF_CFGFILE . ".tmp";
    $ok = file_put_contents($tmp, json_encode($cfg, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)) !== false;
    return $ok && rename($tmp, $EF_CFGFILE);
}

function ef_plugin_version() {
    global $EF_RUNTIME, $EF_BINDIR;
    $st = @json_decode(@file_get_contents("$EF_RUNTIME/state.json"), true);
    if (!empty($st["version"])) return (string)$st["version"];
    $py = @file_get_contents("$EF_BINDIR/energyflow.py");
    return ($py && preg_match('/^VERSION = "([^"]+)"/m', $py, $m)) ? $m[1] : "?";
}

// Einstellungen bis smashm2 1.x (Visualisierung war damals in smashm2) auf energyflow abbilden
function ef_from_smashm2($old) {
    $n = ef_defaults();
    $om = $old["mqtt"] ?? [];
    foreach (["use_loxberry", "host", "port", "user", "pass", "retain"] as $k) if (array_key_exists($k, $om)) $n["mqtt"][$k] = $om[$k];
    $t = trim((string)($om["topic"] ?? "smashm2"), "/") ?: "smashm2";
    $n["grid"]["smashm2_topic"] = $t;
    foreach (["throttle", "only_changed"] as $k) if (isset($old["publish"][$k])) $n["publish"][$k] = $old["publish"][$k];
    $flow = false;
    foreach (["pv", "battery", "wallbox", "heatpump", "loxone", "external"] as $sec) {
        if (!is_array($old[$sec] ?? null)) continue;
        foreach ($old[$sec] as $k => $v) if (array_key_exists($k, $n[$sec])) $n[$sec][$k] = $v;
        if (($old[$sec]["source"] ?? "none") !== "none" && in_array($sec, ["pv", "battery", "wallbox", "heatpump"], true)) $flow = true;
    }
    foreach (["public", "max_power"] as $k) if (isset($old["visu"][$k])) $n["visu"][$k] = $old["visu"][$k];
    if (is_array($old["visu"]["colors"] ?? null)) $n["visu"]["colors"] = ef_merge($n["visu"]["colors"], $old["visu"]["colors"]);
    if ($flow) { $n["mqtt"]["compat_topic"] = $t; $n["mqtt"]["forward"] = "none"; }
    return $n;
}

// Einstellungen aus einer gesicherten Datei übernehmen: nur bekannte Abschnitte, fehlende Werte = Standard
function ef_import_settings($in, $cur, $take_pass) {
    $type = $in["_energyflow"]["type"] ?? ($in["_smashm2"]["type"] ?? "");
    if ($type === "smashm2-settings") {
        $n = ef_from_smashm2($in);
    } else {
        unset($in["_energyflow"]);
        $def = ef_defaults();
        $n = ef_merge($def, array_intersect_key($in, $def));
        foreach ($def as $k => $v) if (is_array($v) && !is_array($n[$k])) $n[$k] = $v;
    }
    if (!$take_pass) $n["mqtt"]["pass"] = $cur["mqtt"]["pass"] ?? "";
    foreach (ef_color_defs() as $k => $d) {
        $c = strtolower((string)($n["visu"]["colors"][$k] ?? ""));
        $n["visu"]["colors"][$k] = preg_match('/^#[0-9a-f]{6}$/', $c) ? $c : $d[0];
    }
    return $n;
}

function ef_token() {
    global $EF_CFGDIR;
    $f = "$EF_CFGDIR/.csrf";
    $t = is_readable($f) ? trim(file_get_contents($f)) : "";
    if (strlen($t) < 32) {
        $t = bin2hex(random_bytes(24));
        @file_put_contents($f, $t);
        @chmod($f, 0600);
    }
    return $t;
}
function ef_check_token($t) {
    return is_string($t) && hash_equals(ef_token(), $t);
}

function ef_valid_topic($t) {
    return $t !== "" && strlen($t) <= 200 && !preg_match('/[#+]/', $t) && (bool)preg_match('/^[A-Za-z0-9_\-\/.:]+$/', $t);
}
function ef_valid_io($n) {
    return $n !== "" && strlen($n) <= 120 && !preg_match('/[\/\\\\\x00-\x1f]/', $n);
}
function ef_valid_time($t) {
    return (bool)preg_match('/^([01]?\d|2[0-3]):[0-5]\d$/', $t);
}

// Miniserver aus der LoxBerry-Konfiguration: [Nr => Name]
function ef_miniservers() {
    global $lbsconfigdir, $EF_LBHOME;
    $g = @json_decode(@file_get_contents((isset($lbsconfigdir) ? $lbsconfigdir : "$EF_LBHOME/config/system") . "/general.json"), true);
    $out = [];
    foreach (($g["Miniserver"] ?? []) as $no => $ms) $out[(string)$no] = trim(($ms["Name"] ?? "") . " (" . ($ms["Ipaddress"] ?? "?") . ")");
    return $out;
}

function ef_restart() {
    global $EF_BINDIR;
    exec(escapeshellarg("$EF_BINDIR/energyflow_ctl.sh") . " restart > /dev/null 2>&1 &");
}

function h($s) {
    return htmlspecialchars((string)$s, ENT_QUOTES, "UTF-8");
}

function ef_current_logfile() {
    global $EF_RUNTIME, $EF_LOGDIR;
    $f = @trim(@file_get_contents("$EF_RUNTIME/logfile"));
    if ($f && is_readable($f)) return $f;
    $files = glob("$EF_LOGDIR/*.log") ?: [];
    usort($files, function ($a, $b) { return filemtime($b) - filemtime($a); });
    return $files[0] ?? null;
}
