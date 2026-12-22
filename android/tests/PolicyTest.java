package com.chxpro.webstart.clip;

public class PolicyTest {
    static void check(boolean ok) { if (!ok) throw new AssertionError(); }
    public static void main(String[] args) {
        check(!ClipPolicy.allowed("private", true));
        for (String text : new String[]{"", "  ", "123456", "012 345", "验证码：7890",
                "Verification code 123456", "Bearer example", "-----BEGIN PRIVATE KEY-----",
                "github_pat_abcdefghijklmnopqrstuvwxyz", "x".repeat(100001)}) {
            check(!ClipPolicy.allowed(text, false));
        }
        for (String text : new String[]{"会议下午三点 📎", "https://example.org/a?q=1234",
                "hello\nworld", "x".repeat(100000)}) check(ClipPolicy.allowed(text, false));
        System.out.println("Clipboard policy tests passed");
    }
}
