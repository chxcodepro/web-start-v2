#!/system/bin/sh
set -eu
cd "${0%/*}"
op=${1:-status}
case "$op" in status|prepare|connect|enable|stop|disconnect) ;; *) exit 2 ;; esac
case "${2:-}" in *[!a-zA-Z0-9_-]*) exit 2 ;; esac
if [ "$op" = connect ]; then
  [ "$#" -eq 2 ] || exit 2
  [ "${#2}" -ge 380 ] && [ "${#2}" -le 1230 ] || exit 2
else
  [ "$#" -le 1 ] || exit 2
fi
bridge() {
  CLASSPATH="$PWD/sync.jar" /system/bin/app_process /system/bin com.chxpro.webstart.clip.Bridge "$@"
}
if [ "$op" != disconnect ] && [ "$op" != stop ]; then
  if [ -e disable ] || [ -e remove ]; then
    bridge disconnect >/dev/null 2>&1 || :
    echo 'WS2:disabled:模块未启用'
    exit 0
  fi
  if [ "$(am get-current-user)" != 0 ]; then
    echo 'WS2:disabled:非主用户'
    exit 0
  fi
fi
if [ "$op" != prepare ]; then
  bridge "$op" ${2:+"$2"}
  exit
fi
n=0
while [ "$n" -le 12 ]; do
  state=$(bridge prepare)
  if [ "$state" != "WS2:offline:" ]; then
    printf '%s\n' "$state"
    exit 0
  fi
  if [ "$n" -eq 0 ]; then
    nohup setsid sh "$PWD/session.sh" </dev/null >/dev/null 2>&1 &
  fi
  n=$((n + 1))
  sleep 0.25
done
echo 'WS2:error:系统未启动同步进程'
exit 1
