#!/bin/bash
# Läuft als Benutzer loxberry nach der Installation
chmod 755 REPLACELBPBINDIR/*.sh REPLACELBPBINDIR/*.py 2>/dev/null
mkdir -p "REPLACELBPDATADIR" "REPLACELBPLOGDIR"
if ! command -v python3 > /dev/null; then
    echo "<FAIL> python3 nicht gefunden"
    exit 2
fi
REPLACELBPBINDIR/energyflow_ctl.sh restart
echo "<OK> energyflow installiert. Einstellungen aus smashm2 werden beim ersten Start automatisch übernommen."
exit 0
