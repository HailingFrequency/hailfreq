package radio;

import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;

/** Desktop build only. Export the validated leaf, never copy arbitrary input bytes. */
public final class Assets {
    public static void main(String[] args) throws Exception {
        Path folder = Path.of(args[2]);
        try (InputStream pem = Files.newInputStream(Path.of(args[1]))) {
            byte[] der = Link.certificate(Link.address(args[0]), pem).getEncoded();
            Files.write(folder.resolve("desktop.der"), der);
            Files.writeString(folder.resolve("ip"), args[0]);
        }
    }
}
