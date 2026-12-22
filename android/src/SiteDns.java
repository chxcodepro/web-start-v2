package com.chxpro.webstart.clip;

import java.io.IOException;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import okhttp3.Dns;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.json.JSONArray;
import org.json.JSONObject;

final class SiteDns implements Dns {
    private static final String RESOLVER = "https://223.5.5.5/resolve?name=";
    private final String site;
    private final Dns system;
    private final OkHttpClient resolver = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .callTimeout(5, TimeUnit.SECONDS).build();

    SiteDns(Dns system, String site) { this.system = system; this.site = site; }

    static boolean denied(Throwable e) {
        for (int depth = 0; depth < 8 && e != null; depth++, e = e.getCause()) {
            String message = String.valueOf(e.getMessage());
            if (e instanceof SecurityException || message.contains("EACCES") || message.contains("EPERM")
                || message.contains("Permission denied") || message.contains("Operation not permitted")) return true;
        }
        return false;
    }

    @Override public List<InetAddress> lookup(String host) throws UnknownHostException {
        try {
            return system.lookup(host);
        } catch (UnknownHostException failure) {
            if (!site.equalsIgnoreCase(host) || denied(failure)) throw failure;
        }
        Request query = new Request.Builder().url(RESOLVER + site + "&type=A").header("Accept", "application/dns-json").build();
        try (Response response = resolver.newCall(query).execute()) {
            if (response.code() != 200) throw new IOException();
            JSONObject data = new JSONObject(ClipboardApi.read(response, 16384));
            if (data.getInt("Status") != 0 || data.optBoolean("TC")) throw new IOException();
            JSONArray answers = data.getJSONArray("Answer");
            List<InetAddress> addresses = new ArrayList<>();
            for (int i = 0; i < answers.length() && addresses.size() < 4; ++i) {
                JSONObject answer = answers.getJSONObject(i);
                if (answer.getInt("type") != 1) continue;
                String[] pieces = answer.getString("data").split("\\.", -1);
                if (pieces.length != 4) continue;
                byte[] bytes = new byte[4];
                for (int j = 0; j < 4; j++) {
                    if (!pieces[j].matches("[0-9]{1,3}") || Integer.parseInt(pieces[j]) > 255) throw new IOException();
                    bytes[j] = (byte) Integer.parseInt(pieces[j]);
                }
                InetAddress target = InetAddress.getByAddress(host, bytes);
                if (target.isAnyLocalAddress() || target.isLoopbackAddress() || target.isLinkLocalAddress()
                    || target.isSiteLocalAddress() || target.isMulticastAddress()) continue;
                addresses.add(target);
            }
            if (addresses.isEmpty()) throw new IOException();
            return addresses;
        } catch (Exception cause) {
            UnknownHostException failure = new UnknownHostException("fallback");
            failure.initCause(cause);
            throw failure;
        }
    }
}
