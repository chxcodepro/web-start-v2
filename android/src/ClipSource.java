package com.chxpro.webstart.clip;

import android.app.KeyguardManager;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Handler;
import android.os.PersistableBundle;

final class ClipSource {
    private final Session session;
    private final ClipboardManager clipboard;
    private interface LockState { boolean locked(); }
    private final LockState lock;
    private final Handler main;
    private final ClipboardManager.OnPrimaryClipChangedListener listener = () -> read(true);
    private long last;
    private long started;
    private boolean active;

    ClipSource(Context shell, Session session, Handler main) {
        if (shell.checkSelfPermission("android.permission.READ_CLIPBOARD_IN_BACKGROUND")
                != PackageManager.PERMISSION_GRANTED) throw new SecurityException();
        this.session = session;
        this.main = main;
        clipboard = shell.getSystemService(ClipboardManager.class);
        lock = lockState(shell);
    }

    private static LockState lockState(Context shell) {
        try {
            KeyguardManager manager = shell.getSystemService(KeyguardManager.class);
            if (manager != null) return manager::isDeviceLocked;
        } catch (IllegalStateException unavailable) {}
        try {
            Object binder = Class.forName("android.os.ServiceManager").getMethod("getService", String.class)
                .invoke(null, "trust");
            Object trust = Class.forName("android.app.trust.ITrustManager$Stub")
                .getMethod("asInterface", android.os.IBinder.class).invoke(null, binder);
            Class<?> type = Class.forName("android.app.trust.ITrustManager");
            java.lang.reflect.Method method;
            try { method = type.getMethod("isDeviceLocked", int.class, int.class); }
            catch (NoSuchMethodException older) { method = type.getMethod("isDeviceLocked", int.class); }
            final java.lang.reflect.Method query = method;
            Object[] args = query.getParameterCount() == 2 ? new Object[]{0, 0} : new Object[]{0};
            return () -> {
                try { return (Boolean) query.invoke(trust, args); }
                catch (ReflectiveOperationException error) { throw new IllegalStateException(error); }
            };
        } catch (ReflectiveOperationException error) { throw new IllegalStateException(error); }
    }

    void start() {
        started = System.currentTimeMillis();
        ClipDescription before = lock.locked() ? null : clipboard.getPrimaryClipDescription();
        last = before == null ? 0 : before.getTimestamp();
        active = true;
        clipboard.addPrimaryClipChangedListener(listener);
        main.postDelayed(check, 1500);
    }

    void stop() {
        active = false;
        main.removeCallbacks(check);
        try { clipboard.removePrimaryClipChangedListener(listener); } catch (RuntimeException ignored) {}
    }

    private final Runnable check = new Runnable() {
        public void run() {
            if (!active) return;
            read(false);
            if (active) main.postDelayed(this, 1500);
        }
    };

    private void read(boolean callback) {
        if (!active || !session.visible()) return;
        try {
            if (lock.locked()) {
                started = System.currentTimeMillis();
                return;
            }
            ClipDescription desc = clipboard.getPrimaryClipDescription();
            if (desc == null) {
                if (callback) session.report("未读到新内容");
                return;
            }
            long time = desc.getTimestamp();
            if (!fresh(time, callback)) return;
            if (sensitive(desc)) {
                last = time;
                session.report("已跳过敏感内容");
                return;
            }
            ClipData data = clipboard.getPrimaryClip();
            if (data == null) { session.report("剪贴板读取受限"); return; }
            long copied = data.getDescription().getTimestamp();
            if (!fresh(copied, callback)) return;
            last = copied;
            if (sensitive(data.getDescription())) { session.report("已跳过敏感内容"); return; }
            CharSequence text = data.getItemCount() == 1 ? data.getItemAt(0).getText() : null;
            if (text == null) { session.report("已跳过非文本内容"); return; }
            if (text.length() > 100000) { session.report("文字过长"); return; }
            String value = text.toString();
            if (!ClipPolicy.allowed(value, false)) { session.report("已过滤本次复制"); return; }
            session.submit(value);
        } catch (RuntimeException denied) { session.stop("剪贴板读取受限"); }
    }

    private boolean fresh(long time, boolean callback) {
        return time == 0 ? callback : time >= started && time != last;
    }

    private static boolean sensitive(ClipDescription description) {
        PersistableBundle extras = description.getExtras();
        return extras != null && extras.getBoolean("android.content.extra.IS_SENSITIVE", false);
    }
}
