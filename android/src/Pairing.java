package com.chxpro.webstart.clip;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.spec.MGF1ParameterSpec;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;

final class Pairing {
    static final class Credentials {
        final String host;
        final String password;
        Credentials(String value) {
            int split = value.indexOf('\n');
            if (split <= 0) throw new IllegalArgumentException();
            host = value.substring(0, split);
            password = value.substring(split + 1);
            if (password.length() < 6 || password.length() > 128 || host.length() > 253
                || !host.matches("(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?"))
                throw new IllegalArgumentException();
        }
    }
    private KeyPair pair;
    private long expires;

    synchronized String prepare() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        pair = generator.generateKeyPair();
        expires = System.nanoTime() + 60000000000L;
        return Base64.getUrlEncoder().withoutPadding().encodeToString(pair.getPublic().getEncoded());
    }

    synchronized Credentials take(String envelope) throws Exception {
        KeyPair current = pair;
        pair = null;
        if (current == null || System.nanoTime() > expires) throw new IllegalStateException();
        byte[] data = Base64.getUrlDecoder().decode(envelope);
        if (data.length < 290 || data.length > 922) throw new IllegalArgumentException();
        Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
        rsa.init(Cipher.DECRYPT_MODE, current.getPrivate(), new OAEPParameterSpec(
            "SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT));
        byte[] secret = rsa.doFinal(data, 0, 256);
        try {
            Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
            aes.init(Cipher.DECRYPT_MODE, new SecretKeySpec(secret, "AES"), new GCMParameterSpec(128, data, 256, 12));
            byte[] clear = aes.doFinal(data, 268, data.length - 268);
            try {
                return new Credentials(new String(clear, StandardCharsets.UTF_8));
            } finally { Arrays.fill(clear, (byte) 0); }
        } finally { Arrays.fill(secret, (byte) 0); }
    }
}
