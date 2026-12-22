package com.chxpro.webstart.clip;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.service.notification.StatusBarNotification;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.*;

public final class Session {
    private static final String CHANNEL = "webstart_clipboard_sync";
    private static final int NOTICE = 395103;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Pairing pairing = new Pairing();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private Context shell;
    private NotificationManager notices;
    private ClipSource source;
    private String token;
    private String site;
    private ClipboardApi api;
    private StringBuilder pending = new StringBuilder();
    private boolean uploading;
    private int generation;
    private String detail = "";
    private boolean starting;
    private final Runnable expire = () -> { if (source == null && !starting) exit(); };

    public static void main(String[] args) throws Exception {
        if (Process.myUid() != 2000) throw new SecurityException();
        Looper.prepareMainLooper();
        LocalServerSocket server = new LocalServerSocket(Bridge.NAME);
        Session instance = new Session();
        instance.main.postDelayed(instance.expire, 90000);
        new Thread(() -> instance.serve(server), "webstart-control").start();
        Looper.loop();
    }

    private void serve(LocalServerSocket server) {
        while (true) {
            try (LocalSocket socket = server.accept()) {
                if (socket.getPeerCredentials().getUid() != 0) continue;
                socket.setSoTimeout(3000);
                DataInputStream input = new DataInputStream(socket.getInputStream());
                String op = input.readUTF();
                String arg = input.readUTF();
                DataOutputStream out = new DataOutputStream(socket.getOutputStream());
                if ("prepare".equals(op)) {
                    out.writeUTF("WS2:key:" + pairing.prepare());
                } else {
                    FutureTask<String> task = new FutureTask<>(() -> command(op, arg));
                    main.post(task);
                    out.writeUTF(task.get(8, TimeUnit.SECONDS));
                }
                out.flush();
                if ("disconnect".equals(op)) { main.post(this::exit); return; }
            } catch (Exception ignored) {}
        }
    }

    private String command(String op, String arg) {
        if ("connect".equals(op) && !starting && token == null) {
            if (!initialize()) return "WS2:idle:系统环境初始化失败";
            Pairing.Credentials credentials;
            try { credentials = pairing.take(arg); }
            catch (IllegalArgumentException e) { return "WS2:idle:域名或密码格式错误"; }
            catch (Exception e) { return "WS2:idle:安全配对失败"; }
            site = credentials.host;
            starting = true;
            detail = "正在连接网站";
            int id = ++generation;
            ClipboardApi request = api = networkClient();
            worker.execute(() -> {
                try {
                    String credential = request.unlock(credentials.password);
                    main.post(() -> {
                        if (generation != id) return;
                        token = credential;
                        enable();
                    });
                } catch (Exception error) {
                    main.post(() -> { if (generation == id) stop(failure("连接", error)); });
                }
            });
        } else if ("enable".equals(op) && token != null && source == null && !starting) {
            enable();
        } else if ("stop".equals(op) || "disconnect".equals(op)) {
            if ("disconnect".equals(op)) token = null;
            stop(token == null ? "已断开连接" : "同步已暂停");
        }
        String mode = starting ? "starting" : source != null ? "running" : token != null ? "linked" : "idle";
        return "WS2:" + mode + ":" + ("idle".equals(mode) ? "" : site + "|") + detail;
    }

    private boolean initialize() {
        try {
            if (shell == null) {
                Class<?> thread = Class.forName("android.app.ActivityThread");
                Object runtime = thread.getMethod("systemMain").invoke(null);
                Context system = (Context) thread.getMethod("getSystemContext").invoke(runtime);
                Context context = system.createPackageContext("com.android.shell", 0);
                if (context.getApplicationInfo().uid != Process.myUid()) return false;
                if (!context.getPackageName().equals(context.getOpPackageName())) {
                    Class<?> impl = Class.forName("android.app.ContextImpl");
                    java.lang.reflect.Field info = impl.getDeclaredField("mPackageInfo");
                    info.setAccessible(true);
                    java.lang.reflect.Method create = impl.getDeclaredMethod("createAppContext", thread, info.getType());
                    create.setAccessible(true);
                    context = (Context) create.invoke(null, runtime, info.get(context));
                }
                if (!"com.android.shell".equals(context.getOpPackageName())
                        || context.getApplicationInfo().uid != Process.myUid()) return false;
                shell = context;
            }
            notices = shell.getSystemService(NotificationManager.class);
            return true;
        } catch (Throwable e) { return false; }
    }

    private ClipboardApi networkClient() {
        return new ClipboardApi(host -> {
            try {
                ConnectivityManager manager = shell.getSystemService(ConnectivityManager.class);
                Network network = manager == null ? null : manager.getActiveNetwork();
                if (network != null) return Arrays.asList(network.getAllByName(host));
            } catch (SecurityException | java.net.UnknownHostException ignored) {}
            return okhttp3.Dns.SYSTEM.lookup(host);
        }, site);
    }

    private void enable() {
        starting = true;
        main.removeCallbacks(expire);
        int id = ++generation;
        if (api == null) api = networkClient();
        try {
            notices.createNotificationChannel(new NotificationChannel(CHANNEL, "Web Start 剪贴板同步",
                NotificationManager.IMPORTANCE_LOW));
            if (!permitted()) { stop("系统 Shell 通知已关闭"); return; }
            detail = "正在启动监听";
            Notification notice = new Notification.Builder(shell, CHANNEL)
                .setContentTitle("Web Start · 剪贴板同步")
                .setContentText(site)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true).setOngoing(true).build();
            notices.notify(NOTICE, notice);
        } catch (RuntimeException e) { stop("系统 Shell 通知不可用"); return; }
        main.postDelayed(() -> {
            if (generation != id || !visible()) return;
            try {
                source = new ClipSource(shell, this, main);
                source.start();
                starting = false;
                detail = "等待新复制";
            } catch (SecurityException denied) { stop("剪贴板权限被拒绝"); }
            catch (RuntimeException e) { stop("系统不支持剪贴板监听"); }
        }, 650);
    }

    private boolean permitted() {
        NotificationChannel ch = notices.getNotificationChannel(CHANNEL);
        return notices.areNotificationsEnabled() && ch != null && ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    boolean visible() {
        try {
            if (permitted()) {
                for (StatusBarNotification item : notices.getActiveNotifications()) {
                    if (item.getId() == NOTICE && CHANNEL.equals(item.getNotification().getChannelId())) return true;
                }
            }
        } catch (RuntimeException ignored) {}
        stop("同步通知不可见");
        return false;
    }

    void report(String message) {
        generation++;
        detail = message;
    }

    private void progress(int id, String message) {
        main.post(() -> { if (generation == id) detail = message; });
    }

    void submit(String text) {
        try { ClipboardApi.appendLine(pending, text); }
        catch (ClipboardApi.TooLarge full) { report("剪贴板容量不足"); return; }
        report("已读取 · 等待上传");
        if (!uploading) flush();
    }

    private void flush() {
        uploading = true;
        int id = generation;
        String text = pending.toString();
        pending = new StringBuilder();
        String credential = token;
        ClipboardApi request = api;
        worker.execute(() -> {
            boolean sent = false;
            try {
                progress(id, "上传中");
                org.json.JSONObject saved = request.append(credential, text);
                sent = true;
                progress(id, "已上传 · 核对中");
                boolean confirmed = request.confirmed(credential, saved.getString("revision"), saved.getString("content"));
                String time = new SimpleDateFormat("HH:mm:ss", Locale.CHINA).format(new Date());
                progress(id, confirmed ? "云端已确认 · " + time : "已上传 · 云端版本不同");
            } catch (ClipboardApi.InvalidToken invalid) {
                main.post(() -> { if (api == request) { token = null; stop("凭证已失效"); } });
            } catch (Exception error) {
                progress(id, failure(sent ? "已上传 · 核对" : "上传", error));
            } finally {
                main.post(() -> {
                    if (api != request) return;
                    uploading = false;
                    if (pending.length() > 0) flush();
                });
            }
        });
    }

    private static String failure(String phase, Exception error) {
        if (SiteDns.denied(error)) return "Shell 联网权限受限";
        if (error instanceof ClipboardApi.TooLarge) return "剪贴板容量不足";
        if (error instanceof ClipboardApi.HttpFailure) return phase + "失败 · HTTP " + ((ClipboardApi.HttpFailure) error).code;
        if (error instanceof java.io.InterruptedIOException) return phase + "超时";
        if (error instanceof java.net.UnknownHostException) return "fallback".equals(error.getMessage())
            ? "系统与备用解析均失败" : "网络主机解析失败";
        if (error instanceof java.net.ConnectException) return "网站连接失败";
        if (error instanceof javax.net.ssl.SSLException) return "安全连接失败";
        return phase + "失败";
    }

    void stop(String message) {
        report(message);
        starting = false;
        if (source != null) source.stop();
        source = null;
        uploading = false;
        pending = new StringBuilder();
        ClipboardApi current = api;
        api = null;
        if (current != null) new Thread(current::cancel).start();
        if (notices != null) try { notices.cancel(NOTICE); } catch (RuntimeException ignored) {}
        main.removeCallbacks(expire);
        main.postDelayed(expire, token == null ? 90000 : 900000);
    }

    private void exit() {
        worker.shutdownNow();
        System.exit(0);
    }
}
