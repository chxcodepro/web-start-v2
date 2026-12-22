#!/usr/bin/env bash
set -euo pipefail
cd "$1"
test -s sync.jar
test ! -e WebStartClip.apk
test ! -e service.sh
for file in *.sh; do bash -n "$file"; done
sed -e 's,/system/bin/app_process,session_process,g' -e 's,/data/local/tmp/,./,g' -e 's/sleep 3/sleep 0.05/g' session.sh > mock-session.sh
function su() {
  if [ "$1" = -g ]; then
    test "${legacy:-}" != yes || return 1
    test "$2" = 2000 && test "$3" = -G && test "$4" = 3003 || return 1
    shift 4
    if [ "$3" != "${3#test}" ]; then echo '2000 3003'; return; fi
    touch network-group
  fi
  test "$1" = 2000 && test "$2" = -c || return 1
  bash -c "$3"
}
function id() { test "$1" = -u && echo 2000; }
function session_process() {
  test "$2" = com.chxpro.webstart.clip.Session || return 1
  cmp -s "$CLASSPATH" sync.jar || return 1
  echo "OK" > reader-started
}
export -f su id session_process
bash ./mock-session.sh
test -s reader-started
test -e network-group
mv network-group verified-group
mv reader-started verified-session
legacy=yes bash ./mock-session.sh
test -s reader-started
test ! -e network-group
test -z "$(find . -maxdepth 1 -name 'webstart.*' -print)"
sed 's,/system/bin/app_process,app_process,g' control.sh > mock-control.sh
function am() { test "$1" = get-current-user && echo "${user:-0}"; }
function app_process() {
  test "$CLASSPATH" = "$PWD/sync.jar" || return 1
  test "$2" = com.chxpro.webstart.clip.Bridge || return 1
  case "$3" in
    status) echo 'WS2:running:等待新复制' ;;
    prepare) echo 'WS2:key:test' ;;
    connect) test "${#4}" = 390; echo 'WS2:starting:正在连接网站' ;;
    stop) echo 'WS2:linked:同步已暂停' ;;
    enable) echo 'WS2:starting:正在启动监听' ;;
    disconnect) echo 'WS2:idle:已断开连接' ;;
    *) return 1 ;;
  esac
}
export -f am app_process
bash ./mock-control.sh status | grep 'WS2:running:'
bash ./mock-control.sh prepare | grep 'WS2:key:'
bash ./mock-control.sh connect "$(printf '%0390d' 1)" | grep 'WS2:starting:'
bash ./mock-control.sh stop | grep 'WS2:linked:'
bash ./mock-control.sh enable | grep 'WS2:starting:'
bash ./mock-control.sh disconnect | grep 'WS2:idle:'
user=10 bash ./mock-control.sh status | grep 'WS2:disabled:'
touch disable
bash ./mock-control.sh status | grep 'WS2:disabled:'
if bash ./mock-control.sh connect 'bad; echo'; then exit 1; fi
if bash ./mock-control.sh open; then exit 1; fi
if bash ./mock-control.sh connect short; then exit 1; fi
if bash ./mock-control.sh status extra; then exit 1; fi
echo 'PASS module controls'
