package com.chxpro.webstart.clip;

import org.json.JSONObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Dns;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

final class ClipboardApi {
    private final String host;
    private final OkHttpClient client;
    private volatile Call active;
    private volatile boolean closed;

    ClipboardApi(Dns system, String host) {
        this.host = host;
        client = new OkHttpClient.Builder().dns(new SiteDns(system, host))
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
            .connectTimeout(8, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS)
            .callTimeout(30, TimeUnit.SECONDS).build();
    }

    void cancel() {
        closed = true;
        Call request = active;
        if (request != null) request.cancel();
        client.connectionPool().evictAll();
    }

    String unlock(String password) throws Exception {
        String token = request(null, new JSONObject().put("password", password)).getString("token");
        if (!token.matches("[0-9a-f]{64}\\.[A-Za-z0-9_-]{43}")) throw new IOException();
        return token;
    }

    static void appendLine(StringBuilder lines, String text) throws TooLarge {
        int length = lines.length();
        String gap = "";
        if (length > 0) {
            String tail = lines.substring(Math.max(0, length - 4)).replace("\r\n", "\n").replace('\r', '\n');
            String head = text.substring(0, Math.min(4, text.length())).replace("\r\n", "\n").replace('\r', '\n');
            boolean before = tail.endsWith("\n"), after = head.startsWith("\n");
            if (!tail.endsWith("\n\n") && !head.startsWith("\n\n")) {
                if (!before && !after) gap = "\n\n";
                else if (!before || !after) gap = "\n";
            }
            if (lines.charAt(length - 1) == '\r' && (gap + head).startsWith("\n")) gap = "\n" + gap;
        }
        if (length + gap.length() + text.length() > 100000) throw new TooLarge();
        lines.append(gap).append(text);
    }

    JSONObject append(String token, String text) throws Exception {
        JSONObject current = request(token, null);
        if (!(current.opt("content") instanceof String) || !(current.opt("revision") instanceof String))
            throw new IOException();
        StringBuilder lines = new StringBuilder(current.getString("content"));
        appendLine(lines, text);
        String merged = lines.toString();
        JSONObject saved = request(token, new JSONObject().put("content", merged));
        if (saved.getString("revision").isEmpty() || !merged.equals(saved.getString("content"))) throw new IOException();
        return saved;
    }

    boolean confirmed(String token, String revision, String text) throws Exception {
        JSONObject read = request(token, null);
        return revision.equals(read.getString("revision")) && text.equals(read.getString("content"));
    }

    static final class InvalidToken extends IOException {}
    static final class TooLarge extends IOException {}
    static final class HttpFailure extends IOException {
        final int code;
        HttpFailure(int code) { this.code = code; }
    }

    static String read(Response response, int limit) throws IOException {
        ResponseBody body = response.body();
        if (body == null || body.source().request(limit + 1L)) throw new IOException();
        return body.source().readUtf8();
    }

    private JSONObject request(String token, JSONObject body) throws Exception {
        String path = token == null ? "/api/clipboard/unlock" : "/api/clipboard";
        Request.Builder builder = new Request.Builder().url("https://" + host + path).header("Cache-Control", "no-cache");
        if (token != null) builder.header("Authorization", "Bearer " + token);
        if (body != null) {
            byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
            if (data.length > 127000) throw new TooLarge();
            builder.method(token == null ? "POST" : "PUT", RequestBody.create(data, MediaType.get("application/json; charset=utf-8")));
        }
        Call call = client.newCall(builder.build());
        active = call;
        try {
            if (closed) throw new IOException();
            try (Response response = call.execute()) {
                if (response.code() == 401) throw new InvalidToken();
                if (response.code() != 200) throw new HttpFailure(response.code());
                return new JSONObject(read(response, 512000));
            }
        } finally { active = null; }
    }
}
