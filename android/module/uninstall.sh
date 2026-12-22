#!/system/bin/sh
cd "${0%/*}" || exit 1
sh ./control.sh disconnect >/dev/null 2>&1 || :
