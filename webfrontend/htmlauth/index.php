<?php
require_once __DIR__ . "/common.php";
register_shutdown_function(function () {
    $e = error_get_last();
    if ($e && in_array($e["type"], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true)) {
        echo "<div style='background:#fde8e8;border:1px solid #f5a3a3;color:#8a1c1c;padding:10px 14px;border-radius:10px;margin:8px 0'>energyflow – PHP-Fehler: "
            . htmlspecialchars($e["message"] . " (" . basename($e["file"]) . ":" . $e["line"] . ")") . "</div>";
    }
});
$HAVE_LBWEB = (bool)stream_resolve_include_path("loxberry_web.php");
if ($HAVE_LBWEB) require_once "loxberry_web.php";

$ef_page = $_GET["page"] ?? "flow";
if (!in_array($ef_page, ["flow", "values", "settings", "log"], true)) $ef_page = "flow";
$ef_token = ef_token();
$ef_cfg = ef_load_config();
$ef_msgs = [];
$ef_errs = [];
$EF_V = "1.2.0";

// ------------------------------------------------------------------ Einstellungen sichern (Download)
if ($ef_page === "settings" && isset($_GET["export"]) && ef_check_token($_GET["token"] ?? "")) {
    $x = $ef_cfg;
    unset($x["_imported"]);
    $x["_energyflow"] = ["type" => "energyflow-settings", "version" => ef_plugin_version(), "exported" => date("c")];
    header("Content-Type: application/json; charset=utf-8");
    header("Content-Disposition: attachment; filename=\"energyflow-einstellungen-" . date("Y-m-d") . ".json\"");
    header("Cache-Control: no-store");
    echo json_encode($x, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

// ------------------------------------------------------------------ Einstellungen laden (Datei)
if ($ef_page === "settings" && $_SERVER["REQUEST_METHOD"] === "POST" && ($_POST["form"] ?? "") === "import") {
    if (!ef_check_token($_POST["token"] ?? "")) {
        $ef_errs[] = "Sicherheits-Token ungültig – bitte Seite neu laden.";
    } elseif (empty($_FILES["settings_file"]["tmp_name"]) || !is_uploaded_file($_FILES["settings_file"]["tmp_name"])) {
        $ef_errs[] = "Bitte eine Einstellungsdatei (.json) auswählen.";
    } elseif ($_FILES["settings_file"]["size"] > 200000) {
        $ef_errs[] = "Die Datei ist zu groß für eine Einstellungsdatei.";
    } else {
        $in = json_decode(file_get_contents($_FILES["settings_file"]["tmp_name"]), true);
        $type = is_array($in) ? ($in["_energyflow"]["type"] ?? ($in["_smashm2"]["type"] ?? "")) : "";
        if (!in_array($type, ["energyflow-settings", "smashm2-settings"], true)) {
            $ef_errs[] = "Das ist keine Einstellungsdatei von energyflow oder smashm2 (erwartet: mit „Einstellungen sichern“ erzeugte .json-Datei).";
        } else {
            $imp = ef_import_settings($in, $ef_cfg, !empty($_POST["import_mqtt_pass"]));
            if (ef_save_config($imp)) {
                $ef_cfg = $imp;
                ef_write_subscriptions($ef_cfg);
                $meta = $in["_energyflow"] ?? $in["_smashm2"];
                $ef_msgs[] = ($type === "smashm2-settings" ? "Energiefluss-Einstellungen aus einer smashm2-Sicherung übernommen" : "Einstellungen aus der Datei geladen")
                    . " (Version " . ($meta["version"] ?? "?") . ", " . ($meta["exported"] ?? "") . "). Der Dienst übernimmt sie innerhalb weniger Sekunden.";
            } else {
                $ef_errs[] = "Konfiguration konnte nicht geschrieben werden ($EF_CFGFILE).";
            }
        }
    }
}

// ------------------------------------------------------------------ Einstellungen speichern
if ($ef_page === "settings" && $_SERVER["REQUEST_METHOD"] === "POST" && ($_POST["form"] ?? "") === "settings") {
    if (!ef_check_token($_POST["token"] ?? "")) {
        $ef_errs[] = "Sicherheits-Token ungültig – bitte Seite neu laden.";
    } else {
        $p = $_POST;
        $b = function ($k) use ($p) { return isset($p[$k]) && $p[$k] === "1"; };
        $s = function ($k, $d = "") use ($p) { return trim((string)($p[$k] ?? $d)); };
        $f = function ($k) use ($p) { return (float)str_replace(",", ".", $p[$k] ?? "1") ?: 1.0; };
        $one = function ($k, $allowed, $d) use ($p) { return in_array($p[$k] ?? "", $allowed, true) ? $p[$k] : $d; };
        $n = $ef_cfg;
        $n["enabled"] = $b("enabled");

        // Netz
        $n["grid"]["source"] = $one("grid_source", ["smashm2", "mqtt", "loxone"], "smashm2");
        $n["grid"]["smashm2_topic"] = trim($s("grid_smashm2_topic", "smashm2"), "/") ?: "smashm2";
        $n["grid"]["power_topic"] = $s("grid_power_topic");
        $n["grid"]["power_io"] = $s("grid_power_io");
        $n["grid"]["power_positive"] = $one("grid_power_positive", ["import", "export"], "import");
        $n["grid"]["factor"] = $f("grid_factor");
        if (!ef_valid_topic($n["grid"]["smashm2_topic"])) $ef_errs[] = "Netz: ungültiges Basis-Topic von smashm2.";
        if ($n["grid"]["source"] === "mqtt" && !ef_valid_topic($n["grid"]["power_topic"])) $ef_errs[] = "Netz: gültiges MQTT-Topic für die Netzleistung angeben (ohne # und +).";
        if ($n["grid"]["source"] === "loxone" && !ef_valid_io($n["grid"]["power_io"])) $ef_errs[] = "Netz: Bezeichnung oder UUID des Loxone-Werts angeben.";

        // PV
        $n["pv"]["source"] = $one("pv_source", ["none", "mqtt", "loxone", "meter"], "none");
        $n["pv"]["topic"] = $s("pv_power_topic");
        $n["pv"]["power_io"] = $s("pv_power_io");
        $n["pv"]["meter_serial"] = preg_replace('/\D/', '', $p["pv_meter_serial"] ?? "");
        $n["pv"]["meter_direction"] = $one("pv_meter_direction", ["export", "import"], "export");
        $n["pv"]["factor"] = $f("pv_factor");
        if ($n["pv"]["source"] === "mqtt" && !ef_valid_topic($n["pv"]["topic"])) $ef_errs[] = "PV: gültiges MQTT-Topic angeben (ohne # und +).";
        if ($n["pv"]["source"] === "loxone" && !ef_valid_io($n["pv"]["power_io"])) $ef_errs[] = "PV: Bezeichnung oder UUID des Loxone-Werts angeben.";
        if ($n["pv"]["source"] === "meter" && $n["pv"]["meter_serial"] === "") $ef_errs[] = "PV: Energy Meter auswählen.";

        // Speicher, Wallbox, Wärmepumpe
        foreach ([["battery", "bat", true, "discharge"], ["wallbox", "wb", true, "charge"], ["heatpump", "hp", false, null]] as $sd) {
            list($sec, $px, $hasSoc, $pos) = $sd;
            $name = ["battery" => "Speicher", "wallbox" => "Wallbox", "heatpump" => "Wärmepumpe"][$sec];
            $n[$sec]["source"] = $one("{$px}_source", ["none", "mqtt", "loxone"], "none");
            $n[$sec]["power_topic"] = $s("{$px}_power_topic");
            $n[$sec]["power_io"] = $s("{$px}_power_io");
            $n[$sec]["factor"] = $f("{$px}_factor");
            if ($hasSoc) {
                $n[$sec]["soc_topic"] = $s("{$px}_soc_topic");
                $n[$sec]["soc_io"] = $s("{$px}_soc_io");
                $n[$sec]["power_positive"] = $one("{$px}_power_positive", ["charge", "discharge"], $pos);
            }
            if ($n[$sec]["source"] === "mqtt") {
                if (!ef_valid_topic($n[$sec]["power_topic"])) $ef_errs[] = "$name: gültiges Leistungs-Topic angeben (ohne # und +).";
                if ($hasSoc && $n[$sec]["soc_topic"] !== "" && !ef_valid_topic($n[$sec]["soc_topic"])) $ef_errs[] = "$name: ungültiges Topic für den Ladezustand.";
            }
            if ($n[$sec]["source"] === "loxone") {
                if (!ef_valid_io($n[$sec]["power_io"])) $ef_errs[] = "$name: Bezeichnung oder UUID des Loxone-Werts für die Leistung angeben (ohne / und \\).";
                if ($hasSoc && $n[$sec]["soc_io"] !== "" && !ef_valid_io($n[$sec]["soc_io"])) $ef_errs[] = "$name: ungültige Bezeichnung für den Ladezustand.";
            }
        }
        $n["loxone"]["miniserver"] = preg_replace('/\D/', '', $p["lox_ms"] ?? "1") ?: "1";
        $li = (int)($p["lox_interval"] ?? 5);
        if ($li < 2 || $li > 300) $ef_errs[] = "Abfrageintervall Miniserver: 2 bis 300 Sekunden.";
        $n["loxone"]["interval"] = max(2, min(300, $li));
        $to = (int)($p["ext_timeout_h"] ?? 48);
        if ($to < 1 || $to > 168) $ef_errs[] = "Gültigkeit externer Werte: 1 bis 168 Stunden.";
        $n["external"]["timeout_h"] = max(1, min(168, $to));

        // MQTT
        $topic = trim($s("mqtt_topic", "energyflow"), "/");
        if (!ef_valid_topic($topic)) $ef_errs[] = "Ungültiges Basis-Topic (erlaubt: A–Z, a–z, 0–9, _ - / . :).";
        $n["mqtt"]["topic"] = $topic;
        $n["mqtt"]["use_loxberry"] = $b("mqtt_use_loxberry");
        $n["mqtt"]["host"] = $s("mqtt_host", "localhost");
        if (!$n["mqtt"]["use_loxberry"] && !preg_match('/^[A-Za-z0-9.\-]+$/', $n["mqtt"]["host"])) $ef_errs[] = "Ungültiger MQTT-Host.";
        $n["mqtt"]["port"] = max(1, min(65535, (int)($p["mqtt_port"] ?? 1883)));
        $n["mqtt"]["user"] = $s("mqtt_user");
        if (($p["mqtt_pass"] ?? "") !== "********") $n["mqtt"]["pass"] = $p["mqtt_pass"] ?? "";
        $n["mqtt"]["retain"] = $b("mqtt_retain");
        $n["mqtt"]["forward"] = $one("mqtt_forward", ["all", "core", "none"], "core");
        $compat = $b("compat_on") ? trim($s("compat_topic", "smashm2"), "/") : "";
        if ($compat !== "" && !ef_valid_topic($compat)) $ef_errs[] = "Ungültiges Topic für die bisherigen smashm2-Werte.";
        if ($compat !== "" && $compat === $topic) $ef_errs[] = "Das Topic für die bisherigen smashm2-Werte muss sich vom eigenen Basis-Topic unterscheiden.";
        if ($topic === $n["grid"]["smashm2_topic"]) $ef_errs[] = "Das Basis-Topic von energyflow darf nicht dasselbe sein wie das von smashm2.";
        $n["mqtt"]["compat_topic"] = $compat;
        $thr = (int)($p["pub_throttle"] ?? 5);
        $n["publish"]["throttle"] = max(2, min(10, $thr));
        $n["publish"]["only_changed"] = $b("pub_only_changed");
        foreach ([$n["pv"]["topic"], $n["battery"]["power_topic"], $n["battery"]["soc_topic"], $n["wallbox"]["power_topic"],
                  $n["wallbox"]["soc_topic"], $n["heatpump"]["power_topic"], $n["grid"]["power_topic"]] as $t) {
            if ($t !== "" && (strpos($t . "/", $topic . "/") === 0 || ($compat !== "" && strpos($t . "/", $compat . "/") === 0)))
                $ef_errs[] = "Quell-Topics dürfen nicht unter „$topic/“" . ($compat !== "" ? " oder „$compat/“" : "") . " liegen (Rückkopplung).";
        }

        // Visualisierung
        $n["visu"]["max_power"] = max(1000, min(100000, (int)($p["visu_max_power"] ?? 10000)));
        $n["visu"]["public"] = $b("visu_public");
        foreach (ef_color_defs() as $k => $d) {
            $v = strtolower($s("color_$k"));
            $n["visu"]["colors"][$k] = preg_match('/^#[0-9a-f]{6}$/', $v) ? $v : $d[0];
        }
        $n["visu"]["kiosk"]["lite"] = $one("kiosk_lite", ["auto", "on", "off"], "auto");
        $n["visu"]["kiosk"]["night"] = $b("kiosk_night");
        foreach (["night_from" => "22:00", "night_to" => "06:00"] as $k => $d) {
            $v = $s("kiosk_$k", $d);
            if (!ef_valid_time($v)) { $ef_errs[] = "Nachtmodus: Uhrzeit im Format HH:MM angeben."; $v = $d; }
            $n["visu"]["kiosk"][$k] = $v;
        }
        $n["visu"]["kiosk"]["night_level"] = max(0, min(100, (int)($p["kiosk_night_level"] ?? 15)));
        $n["visu"]["kiosk"]["shift"] = $b("kiosk_shift");
        $n["dim"]["source"] = $one("dim_source", ["none", "mqtt", "loxone"], "none");
        $n["dim"]["topic"] = $s("dim_topic");
        $n["dim"]["io"] = $s("dim_io");
        if ($n["dim"]["source"] === "mqtt" && !ef_valid_topic($n["dim"]["topic"])) $ef_errs[] = "Abdunkeln: gültiges MQTT-Topic angeben (ohne # und +).";
        if ($n["dim"]["source"] === "loxone" && !ef_valid_io($n["dim"]["io"])) $ef_errs[] = "Abdunkeln: Bezeichnung oder UUID des Loxone-Werts angeben.";

        $ef_cfg = $n;
        if (!$ef_errs) {
            if (ef_save_config($n)) {
                ef_write_subscriptions($n);
                $ef_msgs[] = "Einstellungen gespeichert. Der Dienst übernimmt sie automatisch innerhalb weniger Sekunden.";
            } else {
                $ef_errs[] = "Konfiguration konnte nicht geschrieben werden ($EF_CFGFILE).";
            }
        }
    }
}
if ($ef_page === "settings" && isset($_GET["restart"]) && ef_check_token($_GET["token"] ?? "")) {
    ef_restart();
    $ef_msgs[] = "Dienst wird neu gestartet …";
}

// Adresse als markierbares Feld mit „Kopieren“-Knopf (geht auch auf iPad/iPhone und ohne HTTPS)
function ef_copy_url($path, $label) {
    $id = "u" . substr(md5($path), 0, 8);
    return "<div style='margin:8px 0'><label class='l' for='$id'>" . h($label) . "</label>"
        . "<div style='display:flex;gap:8px'><input data-role='none' type='text' readonly id='$id' data-path='" . h($path) . "' value='" . h($path) . "'"
        . " onclick='this.select();this.setSelectionRange(0,9999)' style='flex:1;min-width:0'>"
        . "<button type='button' data-role='none' class='ef-copy' onclick='efCopy(\"$id\", this)'>Kopieren</button>"
        . " <a data-role='none' data-ajax='false' href='" . h($path) . "' target='_blank' style='align-self:center;color:#b9c4ff;font-size:13px'>Öffnen</a></div></div>";
}

// ------------------------------------------------------------------ Kopf
$navbar = [];
$i = 1;
foreach (["flow" => "Energiefluss", "values" => "Werte & Topics", "settings" => "Einstellungen", "log" => "Log"] as $k => $label) {
    $navbar[$i] = ["Name" => $label, "URL" => "index.php?page=$k"];
    if ($k === $ef_page) $navbar[$i]["active"] = true;
    $i++;
}
$ef_assets = "/plugins/energyflow/assets";
if ($HAVE_LBWEB) {
    LBWeb::lbheader("Energiefluss", "", "");
} else {
    echo "<!DOCTYPE html><html lang='de'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Energiefluss</title></head><body style='font-family:sans-serif;margin:16px;background:#eef1f5'>";
    echo "<div style='margin-bottom:12px'>";
    foreach ($navbar as $nb) echo "<a href='" . h($nb["URL"]) . "' style='margin-right:14px" . (!empty($nb["active"]) ? ";font-weight:bold" : "") . "'>" . h($nb["Name"]) . "</a>";
    echo "</div>";
    $ef_assets = getenv("EF_ASSETS") ?: "../html/assets";
}
?>
<link rel="stylesheet" href="<?= h($ef_assets) ?>/energyflow.css?v=<?= $EF_V ?>">
<script src="<?= h($ef_assets) ?>/energyflow.js?v=<?= $EF_V ?>"></script>
<script>
document.addEventListener("DOMContentLoaded", function () {
  Array.prototype.forEach.call(document.querySelectorAll("input[data-path]"), function (i) {
    i.value = location.protocol + "//" + location.host + i.getAttribute("data-path");
  });
});
function efCopy(id, btn) {
  var i = document.getElementById(id);
  function done() { btn.textContent = "Kopiert ✓"; setTimeout(function () { btn.textContent = "Kopieren"; }, 2000); }
  function fallback() { i.focus(); i.select(); i.setSelectionRange(0, 9999); try { document.execCommand("copy"); done(); } catch (e) { btn.textContent = "Markiert – bitte kopieren"; } }
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(i.value).then(done, fallback); else fallback();
}
</script>
<?php foreach ($ef_errs as $e): ?><div style="background:#fde8e8;border:1px solid #f5a3a3;color:#8a1c1c;padding:10px 14px;border-radius:10px;margin:8px 0"><?= h($e) ?></div><?php endforeach; ?>
<?php foreach ($ef_msgs as $m): ?><div style="background:#e6f7ee;border:1px solid #9fdcb9;color:#145c34;padding:10px 14px;border-radius:10px;margin:8px 0"><?= h($m) ?></div><?php endforeach; ?>
<style>
.ef-set .ef-sec{margin:0 0 16px}
.ef-set .hint{font-size:12px;color:#93a0b8;margin:4px 0 8px;line-height:1.45}
.ef-set .hint b,.ef-set .hint code{color:#cfd6e6}
.ef-set label{color:#e6ebf5;font-size:14px}
.ef-set label.l,.ef-root label.l{display:block;font-weight:600;margin-top:12px;margin-bottom:4px;color:#cfd6e6;font-size:13px}
.ef-set label.cb{display:block;margin:7px 0;cursor:pointer}
.ef-set label.cb input,.ef-set .radios input{margin-right:8px;accent-color:#8b93ff;width:16px;height:16px;vertical-align:-3px}
.ef-set .radios{display:flex;flex-wrap:wrap;gap:6px 18px;margin:4px 0 6px}
.ef-set .row{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:0 18px}
.ef-root input[type=text],.ef-root input[type=number],.ef-root input[type=password],.ef-root input[type=time],.ef-root select{
  width:100%;box-sizing:border-box;background:#0e1628;color:#e6ebf5;border:1px solid rgba(255,255,255,.14);
  border-radius:9px;padding:8px 10px;font-size:14px;font-family:inherit;height:auto;box-shadow:none;margin:0}
.ef-root input:focus,.ef-root select:focus{outline:none;border-color:#8b93ff}
.ef-set .actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:4px}
.ef-set .actions button,.ef-set .actions a,.ef-copy{background:#8b93ff;color:#0b1220 !important;border:0;border-radius:10px;padding:10px 18px;
  font-weight:700;font-size:14px;cursor:pointer;text-decoration:none !important;font-family:inherit}
.ef-copy{padding:8px 14px;border-radius:9px}
.ef-set .actions a{background:rgba(255,255,255,.08);color:#e6ebf5 !important;border:1px solid rgba(255,255,255,.18)}
.ef-set .colors{display:flex;flex-wrap:wrap;gap:8px 18px;margin:4px 0}
.ef-set .colors input[type=color]{width:38px;height:28px;padding:0;border:1px solid rgba(255,255,255,.2);border-radius:6px;background:none;vertical-align:middle;cursor:pointer}
.ef-set .src-off{opacity:.55}
.ef-set .stat{font-size:12px;margin:6px 0 0}
</style>

<?php if (in_array($ef_page, ["flow", "values"], true)): ?>
<div id="ef-app"></div>
<script>ENERGYFLOW.init({mode: <?= json_encode($ef_page) ?>, state: "ajax.php?action=state", history: "ajax.php?action=history"});</script>
<?php if ($ef_page === "flow"): ?>
<div class="ef-root ef-set" style="margin-top:12px"><div class="ef-card"><h3>Vollbild für Wand-Tablet, iPad und iPhone</h3>
<?= ef_copy_url("/admin/plugins/energyflow/kiosk.php", "Vollbild-Ansicht mit LoxBerry-Login") ?>
<?php if ($ef_cfg["visu"]["public"]): ?><?= ef_copy_url("/plugins/energyflow/", "Vollbild-Ansicht ohne Login (Wand-Tablet, iPad, iPhone)") ?>
<?php else: ?><p class="hint">Für ein Tablet an der Wand empfiehlt sich die Ansicht ohne Login: Einstellungen → Visualisierung → „Ansicht ohne Login“.</p><?php endif; ?>
</div></div>
<?php endif; ?>

<?php elseif ($ef_page === "log"): ?>
<div class="ef-root">
  <div class="ef-card"><h3>Aktuelle Logdatei (letzte 300 Zeilen) <a class="ef-btn" onclick="efLog()">Aktualisieren</a></h3>
  <div class="ef-log" id="eflog">lade …</div></div>
</div>
<script>
function efLog() {
  var x = new XMLHttpRequest(); x.open("GET", "ajax.php?action=log&_=" + Date.now());
  x.onload = function () { var e = document.getElementById("eflog"); e.textContent = x.responseText; e.scrollTop = e.scrollHeight; };
  x.send();
}
efLog();
</script>

<?php else: /* settings */
$ef_lbip = $_SERVER["SERVER_ADDR"] ?? "LoxBerry-IP";
$ef_general = @json_decode(@file_get_contents((isset($lbsconfigdir) ? $lbsconfigdir : "$EF_LBHOME/config/system") . "/general.json"), true);
$ef_udpport = !empty($ef_general["Mqtt"]["Udpinport"]) ? (string)$ef_general["Mqtt"]["Udpinport"] : "11884";
$ef_st = @json_decode(@file_get_contents("$EF_RUNTIME/state.json"), true) ?: [];
$chk = function ($v) { return $v ? "checked" : ""; };
$sel = function ($a, $b) { return (string)$a === (string)$b ? "selected" : ""; };
$rad = function ($name, $val, $cur, $label) { return "<label><input data-role='none' type='radio' name='$name' value='" . h($val) . "' " . ((string)$cur === (string)$val ? "checked" : "") . " onchange='efSrc()'>" . h($label) . "</label>"; };
$inp = function ($name, $val, $ph = "") { return "<input data-role='none' type='text' name='$name' id='$name' value='" . h($val) . "' placeholder='" . h($ph) . "'>"; };
$ms = ef_miniservers();
$g = $ef_cfg["grid"]; $pv = $ef_cfg["pv"]; $bt = $ef_cfg["battery"]; $wb = $ef_cfg["wallbox"]; $hp = $ef_cfg["heatpump"]; $kc = $ef_cfg["visu"]["kiosk"];
$live = $ef_st["grid"] ?? [];
?>
<div class="ef-root"><form method="post" action="index.php?page=settings" data-ajax="false" class="ef-set">
<input data-role="none" type="hidden" name="token" value="<?= h($ef_token) ?>">
<input data-role="none" type="hidden" name="form" value="settings">

<?php if (!empty($ef_cfg["_imported"])): ?>
<div class="ef-msg" style="margin-bottom:16px">Diese Einstellungen wurden beim ersten Start aus smashm2 übernommen (<?= h(date("d.m.Y H:i", (int)$ef_cfg["_imported"]["at"])) ?>).
<?php if (!empty($ef_cfg["_imported"]["flow_sources"])): ?>PV, Speicher, Haus und Kennzahlen erscheinen weiter unter <b><?= h($ef_cfg["mqtt"]["compat_topic"]) ?>/…</b> – die Eingänge in Loxone bleiben gültig.<?php endif; ?></div>
<?php endif; ?>

<div class="ef-card ef-sec"><h3>Netz (Bezug / Einspeisung)</h3>
  <p class="hint">Grundlage des Energieflusses ist die Leistung am Netzanschlusspunkt.</p>
  <div class="radios">
    <?= $rad("grid_source", "smashm2", $g["source"], "SMA Home Manager über smashm2 (empfohlen)") ?>
    <?= $rad("grid_source", "mqtt", $g["source"], "MQTT-Topic") ?>
    <?= $rad("grid_source", "loxone", $g["source"], "Loxone-Wert") ?>
  </div>
  <div class="row" data-grid="smashm2">
    <div><label class="l" for="grid_smashm2_topic">Basis-Topic von smashm2</label><?= $inp("grid_smashm2_topic", $g["smashm2_topic"], "smashm2") ?>
      <p class="hint">energyflow liest <code><?= h($g["smashm2_topic"]) ?>/live</code> – im Sekundentakt, ohne Umweg über den Miniserver. Braucht smashm2 ab Version 2.0.</p></div>
  </div>
<?php if ($g["source"] === "smashm2"): ?>
  <p class="stat" data-grid="smashm2"><?= !empty($live["live_age"]) && $live["live_age"] < 10
      ? "<span style='color:#2fcf7a'>Empfang läuft</span> – " . h($live["device"] ?? "Home Manager") . " (SN " . h($live["serial"] ?? "?") . ")"
      : "<span style='color:#f26464'>Derzeit keine Live-Daten von smashm2.</span>" ?></p>
<?php endif; ?>
  <div class="row" data-grid="mqtt">
    <div><label class="l" for="grid_power_topic">Netzleistung Topic (W)</label><?= $inp("grid_power_topic", $g["power_topic"], "z. B. zaehler/power") ?></div>
  </div>
  <div class="row" data-grid="loxone">
    <div><label class="l" for="grid_power_io">Netzleistung: Bezeichnung oder UUID in Loxone</label><?= $inp("grid_power_io", $g["power_io"], "z. B. Netz_Leistung") ?></div>
  </div>
  <div class="row" data-grid="mqtt loxone">
    <div><label class="l" for="grid_power_positive">Positive Werte bedeuten</label>
      <select data-role="none" name="grid_power_positive" id="grid_power_positive">
        <option value="import" <?= $sel($g["power_positive"], "import") ?>>Bezug</option>
        <option value="export" <?= $sel($g["power_positive"], "export") ?>>Einspeisung</option></select></div>
    <div><label class="l" for="grid_factor">Faktor</label><?= $inp("grid_factor", $g["factor"]) ?><p class="hint">1000, wenn der Wert in kW kommt.</p></div>
  </div>
</div>

<?php
// Gemeinsamer Block für die übrigen Quellen
function ef_src_block($title, $sec, $px, $c, $opts) {
    global $rad, $inp, $sel;
    $o = "<div class='ef-card ef-sec'><h3>" . h($title) . "</h3>" . ($opts["hint"] ?? "") . "<div class='radios'>";
    foreach ($opts["sources"] as $v => $l) $o .= $rad("{$px}_source", $v, $c["source"], $l);
    $o .= "</div>";
    $o .= "<div class='row' data-$px='mqtt'><div><label class='l' for='{$px}_power_topic'>Leistung Topic (W)</label>" . $inp("{$px}_power_topic", $c[$opts["topic_field"] ?? "power_topic"], $opts["ph_topic"]) . "</div>";
    if (!empty($opts["soc"])) $o .= "<div><label class='l' for='{$px}_soc_topic'>" . h($opts["soc"]) . " Topic (%)</label>" . $inp("{$px}_soc_topic", $c["soc_topic"], $opts["ph_soc"]) . "</div>";
    $o .= "</div><div class='row' data-$px='loxone'><div><label class='l' for='{$px}_power_io'>Leistung: Bezeichnung oder UUID in Loxone</label>" . $inp("{$px}_power_io", $c["power_io"], $opts["ph_io"]) . "</div>";
    if (!empty($opts["soc"])) $o .= "<div><label class='l' for='{$px}_soc_io'>" . h($opts["soc"]) . ": Bezeichnung oder UUID</label>" . $inp("{$px}_soc_io", $c["soc_io"]) . "</div>";
    $o .= "</div><div class='row' data-$px='mqtt loxone'>";
    if (!empty($opts["positive"])) {
        $o .= "<div><label class='l' for='{$px}_power_positive'>Positive Leistung bedeutet</label><select data-role='none' name='{$px}_power_positive' id='{$px}_power_positive'>";
        foreach ($opts["positive"] as $v => $l) $o .= "<option value='$v' " . $sel($c["power_positive"], $v) . ">" . h($l) . "</option>";
        $o .= "</select></div>";
    }
    $o .= "<div><label class='l' for='{$px}_factor'>Faktor</label>" . $inp("{$px}_factor", $c["factor"]) . "<p class='hint'>1000, wenn der Wert in kW kommt.</p></div></div>";
    return $o . ($opts["extra"] ?? "") . "</div>";
}
$ef_meters = $ef_st["meters"] ?? [];
$ef_mopts = "<option value=''>– bitte wählen –</option>";
$found = false;
foreach ($ef_meters as $m) {
    $ef_mopts .= "<option value='" . h($m["serial"]) . "' " . $sel($pv["meter_serial"], $m["serial"]) . ">" . h(($m["name"] ?: "Energy Meter") . " · SN " . $m["serial"]) . "</option>";
    if ((string)$m["serial"] === (string)$pv["meter_serial"]) $found = true;
}
if ($pv["meter_serial"] !== "" && !$found) $ef_mopts .= "<option value='" . h($pv["meter_serial"]) . "' selected>SN " . h($pv["meter_serial"]) . " (derzeit nicht empfangen)</option>";
$pv_extra = "<div class='row' data-pv='meter'><div><label class='l' for='pv_meter_serial'>Energy Meter (von smashm2 empfangen)</label><select data-role='none' name='pv_meter_serial' id='pv_meter_serial'>$ef_mopts</select></div>"
    . "<div><label class='l' for='pv_meter_direction'>Der Zähler misst die Erzeugung als</label><select data-role='none' name='pv_meter_direction' id='pv_meter_direction'>"
    . "<option value='export' " . $sel($pv["meter_direction"], "export") . ">Einspeisung (−)</option><option value='import' " . $sel($pv["meter_direction"], "import") . ">Bezug (+)</option></select></div></div>"
    . "<p class='hint' data-pv='meter'>Ein zweiter SMA Energy Meter im Speedwire-Netz, z. B. am Wechselrichter. smashm2 reicht dessen Werte im Live-Topic weiter.</p>";
echo ef_src_block("Photovoltaik", "pv", "pv", ["source" => $pv["source"], "power_topic" => $pv["topic"], "power_io" => $pv["power_io"], "factor" => $pv["factor"]], [
    "sources" => ["none" => "keine", "mqtt" => "MQTT-Topic", "loxone" => "Loxone-Wert", "meter" => "SMA Energy Meter"],
    "ph_topic" => "z. B. loxone/pv/power", "ph_io" => "z. B. PV_Leistung", "extra" => $pv_extra]);
echo ef_src_block("Heimspeicher", "battery", "bat", $bt, [
    "sources" => ["none" => "keiner", "mqtt" => "MQTT-Topics", "loxone" => "Loxone-Werte"], "soc" => "Ladezustand",
    "ph_topic" => "z. B. loxone/battery/power", "ph_soc" => "z. B. loxone/battery/soc", "ph_io" => "z. B. Speicher_Leistung",
    "positive" => ["discharge" => "Entladen", "charge" => "Laden"]]);
echo ef_src_block("Bidirektionale Wallbox", "wallbox", "wb", $wb, [
    "hint" => "<p class='hint'>Positive Leistung = Fahrzeug lädt, negative = Fahrzeug speist zurück (V2H/V2G). Der Hausverbrauch wird dann ohne Wallbox angezeigt.</p>",
    "sources" => ["none" => "keine", "mqtt" => "MQTT-Topics", "loxone" => "Loxone-Werte"], "soc" => "Ladezustand Fahrzeug",
    "ph_topic" => "z. B. loxone/wallbox/power", "ph_soc" => "z. B. loxone/wallbox/soc", "ph_io" => "z. B. Wallbox_Leistung",
    "positive" => ["charge" => "Fahrzeug lädt", "discharge" => "Fahrzeug speist zurück"]]);
echo ef_src_block("Wärmepumpe", "heatpump", "hp", $hp, [
    "hint" => "<p class='hint'>Elektrische Leistungsaufnahme als eigener Verbraucher; der Hausverbrauch wird dann ohne Wärmepumpe angezeigt.</p>",
    "sources" => ["none" => "keine", "mqtt" => "MQTT-Topic", "loxone" => "Loxone-Wert"],
    "ph_topic" => "z. B. loxone/heatpump/power", "ph_io" => "z. B. WP_Leistung"]);
?>

<div class="ef-card ef-sec"><h3>Werte aus Loxone</h3>
  <p class="hint"><b>Loxone-Wert (direkt):</b> energyflow liest den Wert selbst über <code>/jdev/sps/io/&lt;Bezeichnung&gt;</code> mit den Miniserver-Zugangsdaten
  aus LoxBerry. Die Bezeichnung muss im Projekt eindeutig sein, sonst die UUID eintragen. Der Benutzer braucht Leserechte.</p>
  <div class="row">
    <div><label class="l" for="lox_ms">Miniserver</label><select data-role="none" name="lox_ms" id="lox_ms"><?php
      if (!$ms) echo "<option value='1'>Miniserver 1 (in LoxBerry nicht gefunden)</option>";
      foreach ($ms as $no => $nm) echo "<option value='" . h($no) . "' " . $sel($ef_cfg["loxone"]["miniserver"], $no) . ">" . h("$no – $nm") . "</option>"; ?></select></div>
    <div><label class="l" for="lox_interval">Abfrageintervall (s)</label><input data-role="none" type="number" name="lox_interval" id="lox_interval" min="2" max="300" value="<?= h($ef_cfg["loxone"]["interval"]) ?>"></div>
    <div><label class="l" for="ext_timeout_h">Gültigkeit von MQTT-Werten (Stunden)</label><input data-role="none" type="number" name="ext_timeout_h" id="ext_timeout_h" min="1" max="168" value="<?= h($ef_cfg["external"]["timeout_h"]) ?>">
      <p class="hint">Loxone sendet per MQTT nur bei Änderung – nachts bleiben 0 W oft lange gleich. So lange gilt der letzte Wert.</p></div>
  </div>
<?php if (!empty($ef_st["loxone"]["active"])): ?>
  <p class="stat">Status: <?= $ef_st["loxone"]["error"] ? "<span style='color:#f26464'>" . h($ef_st["loxone"]["error"]) . "</span>"
      : "<span style='color:#2fcf7a'>Werte werden gelesen</span>" . (!empty($ef_st["loxone"]["miniserver"]) ? " von " . h($ef_st["loxone"]["miniserver"]) : "") ?></p>
<?php endif; ?>
  <details style="margin:10px 0 4px"><summary style="cursor:pointer;color:#b9c4ff;font-size:13px">Werte per MQTT aus Loxone senden – Anleitung</summary>
  <div class="hint" style="margin-top:8px">In Loxone Config einen <b>virtuellen Ausgang</b> mit der Adresse <code>/dev/udp/<?= h($ef_lbip) ?>/<?= h($ef_udpport) ?></code> anlegen,
  darunter je Wert einen <b>virtuellen Ausgangsbefehl</b> mit „Befehl bei EIN“, z. B. <code>loxone/pv/power &lt;v&gt;</code>, <code>loxone/battery/power &lt;v&gt;</code>,
  <code>loxone/battery/soc &lt;v&gt;</code>, <code>loxone/heatpump/power &lt;v&gt;</code>. Hier dann „MQTT-Topic“ wählen und die Topics eintragen.</div></details>
</div>

<div class="ef-card ef-sec"><h3>MQTT</h3>
  <label class="cb"><input data-role="none" type="checkbox" name="enabled" value="1" <?= $chk($ef_cfg["enabled"]) ?>> Werte per MQTT veröffentlichen</label>
  <div class="row">
    <div><label class="l" for="mqtt_topic">Basis-Topic</label><?= $inp("mqtt_topic", $ef_cfg["mqtt"]["topic"]) ?>
      <p class="hint">z. B. <code><?= h($ef_cfg["mqtt"]["topic"]) ?>/house/power</code> → Loxone-Eingang <code><?= h($ef_cfg["mqtt"]["topic"]) ?>_house_power</code></p></div>
    <div><label class="l" for="pub_throttle">Senden alle x Sekunden</label>
      <select data-role="none" name="pub_throttle" id="pub_throttle"><?php for ($x = 2; $x <= 10; $x++) echo "<option value='$x' " . $sel((int)$ef_cfg["publish"]["throttle"], $x) . ">$x s (Mittelwert)</option>"; ?></select>
      <p class="hint">Leistungen werden über diese Zeit gemittelt. Die Anzeige bleibt im Sekundentakt.</p></div>
    <div><label class="l" for="mqtt_forward">Eigene Topics an den Miniserver weiterleiten</label>
      <select data-role="none" name="mqtt_forward" id="mqtt_forward">
        <option value="core" <?= $sel($ef_cfg["mqtt"]["forward"], "core") ?>>Kernwerte (PV, Speicher, Haus, Kennzahlen, Tageswerte …)</option>
        <option value="all" <?= $sel($ef_cfg["mqtt"]["forward"], "all") ?>>Alle (<?= h($ef_cfg["mqtt"]["topic"]) ?>/#)</option>
        <option value="none" <?= $sel($ef_cfg["mqtt"]["forward"], "none") ?>>Keine</option></select>
      <p class="hint">Legt die Datei <code>mqtt_subscriptions.cfg</code> für das MQTT Gateway an.</p></div>
  </div>
  <label class="cb"><input data-role="none" type="checkbox" name="compat_on" value="1" id="compat_on" <?= $chk($ef_cfg["mqtt"]["compat_topic"] !== "") ?>>
    Zusätzlich unter den bisherigen smashm2-Topics veröffentlichen (wie bis smashm2 1.x)</label>
  <div class="row"><div><label class="l" for="compat_topic">Topic dafür</label><?= $inp("compat_topic", $ef_cfg["mqtt"]["compat_topic"] !== "" ? $ef_cfg["mqtt"]["compat_topic"] : $g["smashm2_topic"]) ?></div></div>
  <p class="hint">Dann erscheinen PV, Speicher, Wallbox, Wärmepumpe, Haus, Kennzahlen und deren Tageswerte weiter unter z. B. <code>smashm2/house/power</code>
  und werden an den Miniserver weitergeleitet – vorhandene virtuelle Eingänge in Loxone funktionieren unverändert. Netzwerte liefert smashm2 selbst.</p>
  <label class="cb"><input data-role="none" type="checkbox" name="mqtt_use_loxberry" value="1" <?= $chk($ef_cfg["mqtt"]["use_loxberry"]) ?>> Broker-Zugangsdaten aus LoxBerry (MQTT Gateway) übernehmen</label>
  <div class="row">
    <div><label class="l" for="mqtt_host">Broker (nur ohne LoxBerry-Daten)</label><?= $inp("mqtt_host", $ef_cfg["mqtt"]["host"]) ?></div>
    <div><label class="l" for="mqtt_port">Port</label><input data-role="none" type="number" name="mqtt_port" id="mqtt_port" value="<?= h($ef_cfg["mqtt"]["port"]) ?>"></div>
    <div><label class="l" for="mqtt_user">Benutzer</label><input data-role="none" type="text" name="mqtt_user" id="mqtt_user" value="<?= h($ef_cfg["mqtt"]["user"]) ?>" autocomplete="off"></div>
    <div><label class="l" for="mqtt_pass">Passwort</label><input data-role="none" type="password" name="mqtt_pass" id="mqtt_pass" value="<?= $ef_cfg["mqtt"]["pass"] !== "" ? "********" : "" ?>" autocomplete="new-password"></div>
  </div>
  <label class="cb"><input data-role="none" type="checkbox" name="mqtt_retain" value="1" <?= $chk($ef_cfg["mqtt"]["retain"]) ?>> Retain-Flag setzen</label>
  <label class="cb"><input data-role="none" type="checkbox" name="pub_only_changed" value="1" <?= $chk($ef_cfg["publish"]["only_changed"]) ?>> Nur geänderte Werte senden (alle 5 min vollständig)</label>
</div>

<div class="ef-card ef-sec"><h3>Visualisierung</h3>
  <div class="row">
    <div><label class="l" for="visu_max_power">Skalierung (W)</label><input data-role="none" type="number" name="visu_max_power" id="visu_max_power" value="<?= h($ef_cfg["visu"]["max_power"]) ?>" min="1000" max="100000">
      <p class="hint">Leistung für volle Ringe und größte Punkte, z. B. PV-Spitzenleistung.</p></div>
  </div>
  <label class="l">Farben</label>
  <div class="colors">
<?php foreach (ef_color_defs() as $k => $d): ?>
    <label><input data-role="none" type="color" name="color_<?= h($k) ?>" value="<?= h($ef_cfg["visu"]["colors"][$k] ?? $d[0]) ?>" data-default="<?= h($d[0]) ?>"> <?= h($d[1]) ?></label>
<?php endforeach; ?>
  </div>
  <p class="hint"><a href="#" data-role="none" onclick="Array.prototype.forEach.call(document.querySelectorAll('.colors input'),function(i){i.value=i.getAttribute('data-default')});return false" style="color:#b9c4ff">Standardfarben einsetzen</a> (danach „Speichern“).</p>

  <label class="l">Vollbild für Wand-Tablet, iPad und iPhone</label>
  <label class="cb"><input data-role="none" type="checkbox" name="visu_public" value="1" <?= $chk($ef_cfg["visu"]["public"]) ?>> Ansicht ohne Login freigeben (für ein Tablet an der Wand)</label>
  <?= ef_copy_url("/plugins/energyflow/", "Adresse ohne Login (erst nach „Speichern“ aktiv)") ?>
  <p class="hint">Aktuelle iPads, iPhones und Browser öffnen automatisch die moderne Ansicht, ältere Geräte (z. B. iPad 3) die klassische. Fest vorgeben: <code>index.php?view=modern</code> bzw. <code>index.php?view=classic</code> an die Adresse ohne Login anhängen.</p>
  <p class="hint">Jeder im Heimnetz kann dann die Energiewerte sehen. Einstellungen bleiben geschützt.</p>
  <div class="row">
    <div><label class="l" for="kiosk_lite">Sparsame Darstellung</label>
      <select data-role="none" name="kiosk_lite" id="kiosk_lite">
        <option value="auto" <?= $sel($kc["lite"], "auto") ?>>Automatisch (an für ältere Geräte, z. B. iPad mit iOS 9)</option>
        <option value="on" <?= $sel($kc["lite"], "on") ?>>Immer an</option>
        <option value="off" <?= $sel($kc["lite"], "off") ?>>Aus</option></select>
      <p class="hint">Ohne Leuchteffekt und mit 30 statt 60 Bildern pro Sekunde – schont alte Tablets und deren Akku.</p></div>
  </div>
  <label class="cb"><input data-role="none" type="checkbox" name="kiosk_night" value="1" <?= $chk($kc["night"]) ?>> Nachtmodus: Anzeige nachts abdunkeln</label>
  <div class="row">
    <div><label class="l" for="kiosk_night_from">von</label><input data-role="none" type="text" name="kiosk_night_from" id="kiosk_night_from" value="<?= h($kc["night_from"]) ?>" placeholder="22:00"></div>
    <div><label class="l" for="kiosk_night_to">bis</label><input data-role="none" type="text" name="kiosk_night_to" id="kiosk_night_to" value="<?= h($kc["night_to"]) ?>" placeholder="06:00"></div>
    <div><label class="l" for="kiosk_night_level">Helligkeit nachts (%)</label><input data-role="none" type="number" name="kiosk_night_level" id="kiosk_night_level" min="0" max="100" value="<?= h($kc["night_level"]) ?>">
      <p class="hint">0 = schwarz. Antippen weckt die Anzeige für eine Minute.</p></div>
  </div>
  <label class="l">Abdunkeln von Loxone steuern lassen (z. B. über Präsenz)</label>
  <div class="radios">
    <?= $rad("dim_source", "none", $ef_cfg["dim"]["source"], "nein – nur nach Uhrzeit") ?>
    <?= $rad("dim_source", "mqtt", $ef_cfg["dim"]["source"], "MQTT-Topic") ?>
    <?= $rad("dim_source", "loxone", $ef_cfg["dim"]["source"], "Loxone-Wert") ?>
  </div>
  <div class="row">
    <div data-dim="mqtt"><label class="l" for="dim_topic">Topic</label><?= $inp("dim_topic", $ef_cfg["dim"]["topic"], "z. B. loxone/kiosk/dim") ?></div>
    <div data-dim="loxone"><label class="l" for="dim_io">Bezeichnung oder UUID in Loxone</label><?= $inp("dim_io", $ef_cfg["dim"]["io"], "z. B. Kiosk_Dunkel") ?></div>
  </div>
  <p class="hint" data-dim="mqtt loxone"><b>1 = abdunkeln, 0 = hell</b> (Helligkeit wie oben unter „Helligkeit nachts“). Das Signal hat Vorrang vor dem Zeitplan:
  kommt nachts jemand in den Raum, wird die Anzeige hell. Ohne gültigen Wert gilt wieder der Zeitplan (falls eingeschaltet).
  In Loxone z. B. den Ausgang eines Präsenzmelders invertiert auf einen virtuellen Ausgangsbefehl <code>loxone/kiosk/dim &lt;v&gt;</code> legen
  (Anleitung oben unter „Werte aus Loxone“). Per MQTT reagiert die Anzeige in etwa 2 Sekunden, als Loxone-Wert je nach Abfrageintervall.</p>
  <label class="cb"><input data-role="none" type="checkbox" name="kiosk_shift" value="1" <?= $chk($kc["shift"] ?? true) ?>> Anzeige alle 3 Minuten um wenige Pixel verschieben (verhindert Nachbilder bei Dauerbetrieb)</label>
  <details style="margin:10px 0 4px"><summary style="cursor:pointer;color:#b9c4ff;font-size:13px">Altes iPad als Wandanzeige einrichten</summary>
  <div class="hint" style="margin-top:8px">
  1. Oben „Ansicht ohne Login freigeben“ einschalten und speichern.<br>
  2. Auf dem iPad in Safari die Adresse ohne Login öffnen, dann <b>Teilen → Zum Home-Bildschirm</b>. Vom Home-Bildschirm gestartet läuft die Anzeige im Vollbild ohne Safari-Leisten.<br>
  3. <b>Einstellungen → Allgemein → Automatische Sperre → Nie</b> (bei iOS 9 unter „Allgemein“, ab iOS 10 unter „Anzeige &amp; Helligkeit“).<br>
  4. Optional <b>Einstellungen → Allgemein → Bedienungshilfen → Geführter Zugriff</b> einschalten. Dann die App starten und dreimal die Home-Taste drücken: das iPad bleibt in der Anzeige.<br>
  5. Das iPad dauerhaft am Netzteil betreiben. Die Seite lädt sich alle 6 Stunden selbst neu und verbindet sich nach WLAN-Aussetzern von allein wieder.</div></details>
  <?= ef_copy_url("/admin/plugins/energyflow/kiosk.php", "Vollbild-Ansicht mit LoxBerry-Login") ?>
</div>

<div class="actions">
<button type="submit" data-role="none">Speichern</button>
<a href="index.php?page=settings&amp;restart=1&amp;token=<?= h($ef_token) ?>" data-role="none" data-ajax="false">Dienst neu starten</a>
</div>
</form>

<form method="post" action="index.php?page=settings" enctype="multipart/form-data" data-ajax="false" class="ef-set" style="margin-top:16px">
<input data-role="none" type="hidden" name="token" value="<?= h($ef_token) ?>">
<input data-role="none" type="hidden" name="form" value="import">
<div class="ef-card ef-sec"><h3>Einstellungen sichern &amp; laden</h3>
  <p class="hint">Sichert alle gespeicherten Einstellungen als <code>.json</code>-Datei – z. B. vor einer Neuinstallation oder für einen zweiten LoxBerry.
  Die Datei enthält das MQTT-Passwort, sofern eines eingetragen ist. Laden lässt sich auch eine Sicherung aus smashm2 bis Version 1.2: daraus werden die Energiefluss-Einstellungen übernommen.</p>
  <div class="actions" style="margin-bottom:14px"><a href="index.php?page=settings&amp;export=1&amp;token=<?= h($ef_token) ?>" data-role="none" data-ajax="false" download>Einstellungen sichern (Download)</a></div>
  <label class="l" for="settings_file">Einstellungsdatei laden</label>
  <input data-role="none" type="file" name="settings_file" id="settings_file" accept=".json,application/json" style="color:#e6ebf5;font-size:14px">
  <label class="cb"><input data-role="none" type="checkbox" name="import_mqtt_pass" value="1"> MQTT-Passwort aus der Datei übernehmen (sonst bleibt das hier gespeicherte)</label>
  <p class="hint">Ersetzt alle Einstellungen durch die aus der Datei. Fehlende Werte erhalten den Standard.</p>
  <div class="actions"><button type="submit" data-role="none" onclick="return document.getElementById('settings_file').value ? confirm('Alle Einstellungen durch die Datei ersetzen?') : (alert('Bitte zuerst eine Datei auswählen.'), false)">Einstellungen laden</button></div>
</div>
</form></div>
<script>
function efSrc() {
  var any = false;
  ["grid", "pv", "bat", "wb", "hp", "dim"].forEach(function (k) {
    var v = (document.querySelector("input[name=" + k + "_source]:checked") || {}).value || "none";
    if (v === "loxone") any = true;
    Array.prototype.forEach.call(document.querySelectorAll("[data-" + k + "]"), function (e) {
      e.style.display = e.getAttribute("data-" + k).split(" ").indexOf(v) >= 0 ? "" : "none";
    });
  });
}
efSrc();
</script>
<?php endif; ?>
<?php
if ($HAVE_LBWEB) LBWeb::lbfooter();
else echo "</body></html>";
