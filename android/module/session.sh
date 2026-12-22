#!/system/bin/sh
set -eu
cd "${0%/*}"
set -- 2000
if su -g 2000 -G 3003 2000 -c 'test "$(id -u)" = 2000 && id -G' </dev/null 2>/dev/null | grep -qw 3003; then
  set -- -g 2000 -G 3003 2000
fi
su "$@" -c '
  set -eu
  [ "$(id -u)" = 2000 ] || exit 1
  umask 077
  dir=$(mktemp -d /data/local/tmp/webstart.XXXXXXXX)
  trap '\''rm -f "$dir/sync.jar"; rmdir "$dir"'\'' EXIT
  cat > "$dir/sync.jar"
  chmod 0400 "$dir/sync.jar"
  CLASSPATH="$dir/sync.jar" /system/bin/app_process /system/bin com.chxpro.webstart.clip.Session
' < ./sync.jar &
child=$!
while kill -0 "$child" 2>/dev/null; do
  if [ -e disable ] || [ -e remove ] || [ ! -f module.prop ]; then
    sh ./control.sh disconnect >/dev/null 2>&1 || :
    break
  fi
  sleep 3
done
wait "$child"
