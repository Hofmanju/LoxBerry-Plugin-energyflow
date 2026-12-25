#!/bin/bash
# Gesicherte Konfiguration nach dem Update wiederherstellen
BK="/tmp/$1_upgrade"
if [ -d "$BK" ]; then
    cp -a "$BK/." "REPLACELBPCONFIGDIR/" 2>/dev/null
    rm -rf "$BK"
    echo "<OK> Konfiguration wiederhergestellt"
fi
if [ -d "$BK.data" ]; then
    mkdir -p "REPLACELBPDATADIR"
    cp -an "$BK.data/." "REPLACELBPDATADIR/" 2>/dev/null
    rm -rf "$BK.data"
fi
REPLACELBPBINDIR/energyflow_ctl.sh restart > /dev/null 2>&1
exit 0
