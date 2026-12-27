package radio;

import java.io.*;
import java.net.*;
import java.util.concurrent.atomic.AtomicInteger;

/** JVM-only startup checks. Not bundled in the APK. */
public final class StartupTest {
    public static void main(String[] args) throws Exception {
        AtomicInteger attempts = new AtomicInteger();
        try (InputStream cert = new FileInputStream(args[1]);
             Link link = new Link(args[0], cert, socket -> {
                 int attempt = attempts.incrementAndGet();
                 if (attempt <= 2) throw new NoRouteToHostException("test only");
             })) {
            link.serve(() -> {
                if (attempts.get() != 3) throw new AssertionError("Unexpected dial count");
                System.out.println("READY");
            });
        }
    }
}
