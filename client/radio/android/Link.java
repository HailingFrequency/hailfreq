package radio;

import java.io.*;
import java.net.*;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Semaphore;
import javax.net.ssl.*;

/** The same byte transport runs in the Android service and the desktop smoke test. */
public final class Link implements Closeable {
    interface Route { void bind(Socket socket) throws IOException; }
    private final Route route;
    private final InetAddress desktop;
    private final X509Certificate pin;
    private final SSLSocketFactory tls;
    private final ServerSocket listener = new ServerSocket();
    private final Set<Socket> sockets = new HashSet<>();
    private final Semaphore slots = new Semaphore(16);

    static InetAddress address(String ip) throws IOException {
        if (!ip.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")) throw new IOException("Expected IPv4");
        String[] parts = ip.split("\\.");
        byte[] bytes = new byte[4];
        for (int i = 0; i < 4; i++) bytes[i] = (byte) Integer.parseInt(parts[i]);
        InetAddress addr = InetAddress.getByAddress(bytes);
        if (!addr.isSiteLocalAddress() || !ip.equals(addr.getHostAddress()))
            throw new IOException("Expected canonical private IPv4");
        return addr;
    }

    static X509Certificate certificate(InetAddress addr, InputStream cert) throws Exception {
        X509Certificate pin = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(cert);
        pin.checkValidity();
        if (!pin.getSubjectX500Principal().equals(pin.getIssuerX500Principal()))
            throw new CertificateException("Expected self-signed certificate");
        pin.verify(pin.getPublicKey());
        if (pin.getSubjectAlternativeNames() != null) {
            for (List<?> san : pin.getSubjectAlternativeNames()) {
                if (Integer.valueOf(7).equals(san.get(0)) && addr.getHostAddress().equals(san.get(1)))
                    return pin;
            }
        }
        throw new CertificateException("No matching IP SAN");
    }

    Link(String ip, InputStream cert, Route route) throws Exception {
        this.route = route;
        desktop = address(ip);
        pin = certificate(desktop, cert);
        KeyStore store = KeyStore.getInstance(KeyStore.getDefaultType());
        store.load(null, null);
        store.setCertificateEntry("desktop", pin);
        TrustManagerFactory trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        trust.init(store);
        SSLContext context = SSLContext.getInstance("TLSv1.3");
        context.init(new KeyManager[0], trust.getTrustManagers(), null);
        tls = context.getSocketFactory();
    }

    private synchronized void track(Socket s) throws IOException {
        if (listener.isClosed()) {
            s.close();
            throw new SocketException("Stopped");
        }
        sockets.add(s);
    }

    private synchronized void drop(Socket s) {
        sockets.remove(s);
        try { s.close(); } catch (IOException ignored) { }
    }

    @Override public synchronized void close() {
        try { listener.close(); } catch (IOException ignored) { }
        for (Socket s : new HashSet<>(sockets)) drop(s);
    }

    private SSLSocket connect(Socket raw) throws IOException {
        track(raw);
        route.bind(raw);
        raw.connect(new InetSocketAddress(desktop, 9443), 5000);
        raw.setSoTimeout(5000);
        SSLSocket remote = (SSLSocket) tls.createSocket(raw, desktop.getHostAddress(), 9443, true);
        SSLParameters parameters = remote.getSSLParameters();
        // Match the desktop gateway on both the startup probe and every relay.
        parameters.setProtocols(new String[] { "TLSv1.3" });
        parameters.setEndpointIdentificationAlgorithm("HTTPS");
        remote.setSSLParameters(parameters);
        remote.startHandshake();
        try { pin.checkValidity(); }
        catch (CertificateException expired) { throw new SSLPeerUnverifiedException("Invalid date"); }
        if (!pin.equals(remote.getSession().getPeerCertificates()[0]))
            throw new SSLPeerUnverifiedException("Desktop certificate changed");
        remote.setSoTimeout(0);
        return remote;
    }

    private static void copy(Socket from, Socket to) throws IOException {
        byte[] buf = new byte[16384];
        InputStream in = from.getInputStream();
        OutputStream out = to.getOutputStream();
        for (int n; (n = in.read(buf)) != -1;) out.write(buf, 0, n);
    }

    private void bridge(Socket local) {
        Socket raw = new Socket(Proxy.NO_PROXY);
        try (SSLSocket remote = connect(raw)) {
            new Thread(() -> {
                try { copy(local, remote); } catch (IOException ignored) { }
                finally { drop(raw); drop(local); }
            }, "link-upload").start();
            copy(remote, local);
        } catch (IOException ignored) {
            // One refused/closed connection must not interrupt other browser sockets.
        } finally {
            drop(local);
            drop(raw);
            slots.release();
        }
    }

    void serve(Runnable ready) throws IOException {
        try {
            listener.setReuseAddress(true);
            listener.bind(new InetSocketAddress("127.0.0.1", 18787));
            // During Wi-Fi handover Android may briefly select cellular. Only
            // retry missing routes at startup, never TLS errors or live streams.
            long started = System.nanoTime();
            while (!listener.isClosed()) {
                Socket probe = new Socket(Proxy.NO_PROXY);
                try (SSLSocket checked = connect(probe)) {
                    ready.run();
                    break;
                } catch (NoRouteToHostException missing) {
                    if (System.nanoTime() - started >= 10_000_000_000L) throw missing;
                } finally { drop(probe); }
                try { Thread.sleep(500); }
                catch (InterruptedException stopped) {
                    Thread.currentThread().interrupt();
                    throw new InterruptedIOException("Stopped");
                }
            }
            while (!listener.isClosed()) {
                Socket local = listener.accept();
                track(local);
                if (slots.tryAcquire()) new Thread(() -> bridge(local), "link-download").start();
                else drop(local);
            }
        } finally { close(); }
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 2) throw new IllegalArgumentException("radio.Link IP CERT");
        try (InputStream cert = new FileInputStream(args[1]);
             Link link = new Link(args[0], cert, s -> {})) {
            Runtime.getRuntime().addShutdownHook(new Thread(link::close));
            link.serve(() -> System.out.println("READY"));
        }
    }
}
