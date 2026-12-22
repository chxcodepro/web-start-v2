package com.chxpro.webstart.clip;

import java.util.regex.Pattern;

final class ClipPolicy {
    private static final Pattern SENSITIVE = Pattern.compile(
        "(?i)验证码|校验码|动态口令|一次性密码|私钥|密码\\s*[:：=]|\\b(?:otp|verification code|one.time code|password|passcode|bearer|secret|api[_ -]?key)\\b"
        + "|-----BEGIN [^-]*PRIVATE KEY|(?:gh[pousr]_|github_pat_|sk-|AKIA)[A-Za-z0-9_-]{12,}"
        + "|eyJ[\\w-]{8,}\\.[\\w-]+\\.[\\w-]+");

    static boolean allowed(String text, boolean markedSensitive) {
        if (markedSensitive || text == null || text.length() > 100000) return false;
        String trimmed = text.trim();
        return !trimmed.isEmpty() && !trimmed.matches("[0-9 -]{4,23}")
            && !SENSITIVE.matcher(trimmed).find();
    }
}
