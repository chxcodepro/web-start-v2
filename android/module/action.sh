#!/system/bin/sh
cd "${0%/*}" || exit 1
sh ./control.sh disconnect | cut -d: -f3-
