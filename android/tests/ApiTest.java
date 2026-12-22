package com.chxpro.webstart.clip;

public final class ApiTest {
    private static void checkGap(String left, String right, String expected) throws Exception {
        StringBuilder lines = new StringBuilder(left);
        ClipboardApi.appendLine(lines, right);
        if (!lines.toString().equals(expected)) throw new AssertionError();
    }

    public static void main(String[] args) throws Exception {
        checkGap("", "第一条", "第一条");
        checkGap("上", "下", "上\n\n下");
        checkGap("上\n", "下", "上\n\n下");
        checkGap("上\r\n", "下", "上\r\n\n下");
        checkGap("上\r\n\r\n", "下", "上\r\n\r\n下");
        checkGap("上", "\n下", "上\n\n下");
        checkGap("上\n", "\n下", "上\n\n下");
        checkGap("上\r", "下", "上\r\n\n下");
        checkGap("上\n\n", "下\n多行", "上\n\n下\n多行");
        String site = "copy.example.org";
        ClipboardApi api = new ClipboardApi(host -> { throw new java.net.UnknownHostException(host); }, site);
        String credential = api.unlock("test-webstart-fixture");
        String text = "同步测试 📎\n第二行";
        String revision = api.append(credential, text).getString("revision");
        if (!api.confirmed(credential, revision, text)) throw new AssertionError();
        if (api.confirmed(credential, "different", text)) throw new AssertionError();
        if (api.confirmed(credential, revision, "another")) throw new AssertionError();
        try {
            api.append("invalid", "abc");
            throw new AssertionError();
        } catch (ClipboardApi.InvalidToken expected) {}
        ClipboardApi direct = new ClipboardApi(host -> java.util.Collections.singletonList(java.net.InetAddress.getLoopbackAddress()), site);
        String other = direct.unlock("test-webstart-fixture");
        if (!direct.confirmed(other, revision, text)) throw new AssertionError();
        direct.append(other, "另一台设备\n");
        api.append(credential, "重复");
        StringBuilder burst = new StringBuilder();
        for (String item : new String[]{"重复", "A", "B\nC"}) ClipboardApi.appendLine(burst, item);
        revision = api.append(credential, burst.toString()).getString("revision");
        String expected = text + "\n\n另一台设备\n\n重复\n\n重复\n\nA\n\nB\nC";
        try { api.append(credential, "x".repeat(100000)); throw new AssertionError(); }
        catch (ClipboardApi.TooLarge expectedLimit) {}
        if (!direct.confirmed(other, revision, expected)) throw new AssertionError();
        api.cancel();
        direct.cancel();
        SiteDns blocked = new SiteDns(host -> { throw new java.net.UnknownHostException("EACCES"); }, site);
        try { blocked.lookup(site); throw new AssertionError(); }
        catch (java.net.UnknownHostException denied) { if (!SiteDns.denied(denied)) throw new AssertionError(); }
        System.out.println("PASS DNS, TLS, sequential writers, newline append, repeated/multiline copies, capacity limit and readback");
    }
}
