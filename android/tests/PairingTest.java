package com.chxpro.webstart.clip;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.spec.MGF1ParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;

public class PairingTest {
    public static void main(String[] args) throws Exception {
        Pairing pairing = new Pairing();
        String key = pairing.prepare();
        if (args.length > 0) {
            System.out.println(key);
            String envelope = new BufferedReader(new InputStreamReader(System.in)).readLine();
            Pairing.Credentials c = pairing.take(envelope);
            if (!c.host.equals("copy.example.org") || !c.password.equals("测试! '$(exit 1)' 📎")) throw new AssertionError();
            System.out.println("OK");
            return;
        }
        try { new Pairing.Credentials("password-only"); throw new AssertionError(); }
        catch (IllegalArgumentException expected) {}
        for (String invalid : new String[]{"", " ", "a.b/clip", "http://host.io", "user@host.io", "127.0.0.1", "x..io", "x.io:80"}) {
            try { new Pairing.Credentials(invalid + "\nabcdef"); throw new AssertionError(); }
            catch (IllegalArgumentException expected) {}
        }
        String domain = ("a".repeat(63) + ".").repeat(3) + "b".repeat(61);
        String value = domain + "\n" + "测".repeat(128);
        SecretKey secret = KeyGenerator.getInstance("AES").generateKey();
        Cipher wrap = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
        wrap.init(Cipher.ENCRYPT_MODE, KeyFactory.getInstance("RSA").generatePublic(
            new X509EncodedKeySpec(Base64.getUrlDecoder().decode(key))),
            new OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT));
        Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
        aes.init(Cipher.ENCRYPT_MODE, secret);
        byte[] data = new byte[922];
        wrap.doFinal(secret.getEncoded(), 0, secret.getEncoded().length, data, 0);
        System.arraycopy(aes.getIV(), 0, data, 256, 12);
        aes.doFinal(value.getBytes(StandardCharsets.UTF_8), 0, 638, data, 268);
        String envelope = Base64.getUrlEncoder().withoutPadding().encodeToString(data);
        Pairing.Credentials credentials = pairing.take(envelope);
        if (!domain.equals(credentials.host) || !credentials.password.equals("测".repeat(128))) throw new AssertionError();
        try { pairing.take(envelope); throw new AssertionError(); }
        catch (IllegalStateException expected) {}
        System.out.println("Pairing tests passed");
    }
}
