<?php
// Öffentliche Ansicht: nur Messwerte, keine Konfiguration oder Zugangsdaten
function ef_public_cfg() {
    $dir = getenv("EF_CFGDIR") ?: "REPLACELBPCONFIGDIR";   // setzt der LoxBerry-Installer ein
    $f = "$dir/energyflow.json";
    return is_readable($f) ? (json_decode(file_get_contents($f), true) ?: []) : [];
}
function ef_public_enabled() {
    $cfg = ef_public_cfg();
    return !empty($cfg["visu"]["public"]);
}
