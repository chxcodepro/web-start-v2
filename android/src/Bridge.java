package com.chxpro.webstart.clip;

import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.Process;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;

public final class Bridge {
    static final String NAME = "com.chxpro.webstart.clip.v2";

    public static void main(String[] args) {
        if (Process.myUid() != 0 || args.length < 1 || args.length > 2) throw new SecurityException();
        try (LocalSocket socket = new LocalSocket()) {
            try { socket.connect(new LocalSocketAddress(NAME)); }
            catch (IOException absent) {
                System.out.println("WS2:offline:");
                return;
            }
            if (socket.getPeerCredentials().getUid() != 2000) throw new SecurityException();
            socket.setSoTimeout(35000);
            DataOutputStream output = new DataOutputStream(socket.getOutputStream());
            output.writeUTF(args[0]);
            output.writeUTF(args.length == 2 ? args[1] : "");
            output.flush();
            System.out.println(new DataInputStream(socket.getInputStream()).readUTF());
        } catch (Exception error) {
            System.out.println("WS2:error:本机通信失败");
        }
    }
}
