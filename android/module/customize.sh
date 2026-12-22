[ "$API" -ge 29 ] || abort "Android 10+"
[ -s "$MODPATH/sync.jar" ] || abort "sync.jar 缺失"
for file in action.sh control.sh session.sh uninstall.sh; do
  set_perm "$MODPATH/$file" 0 0 0755
done
set_perm "$MODPATH/sync.jar" 0 0 0444
