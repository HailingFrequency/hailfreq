package radio;

import android.app.*;
import android.content.Intent;
import android.net.*;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import java.io.*;
import java.net.BindException;
import javax.net.ssl.SSLException;

public final class LinkService extends Service {
    // UI and lifecycle callbacks run on the main thread. A session identifies
    // its own worker so a late callback can't reopen Chrome after Stop.
    static MainActivity screen;
    static String message = "Disconnected";
    private static LinkService current;
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile Link active;
    private volatile Object session;
    private boolean connected;

    static boolean running() { return current != null; }
    static boolean ready() { return running() && current.connected; }
    static void stopLink() { if (running()) current.finish("Disconnected"); }
    private static void show(String text) {
        message = text;
        if (screen != null) screen.refresh();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        if (intent == null || "stop".equals(intent.getAction())) {
            finish("Disconnected");
            return START_NOT_STICKY;
        }
        if (running()) return START_NOT_STICKY;
        Object token = new Object();
        session = token;
        current = this;
        connected = false;
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("link", "Wi-Fi link", NotificationManager.IMPORTANCE_LOW));
        indicate("Waiting for Wi-Fi and checking desktop…");
        main.postDelayed(() -> finish("30-minute link expired"), 30 * 60_000L);
        new Thread(() -> runLink(token), "link-listener").start();
        return START_NOT_STICKY;
    }

    private void indicate(String text) {
        int flags = PendingIntent.FLAG_IMMUTABLE;
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), flags);
        PendingIntent stop = PendingIntent.getService(this, 0, new Intent(this, LinkService.class).setAction("stop"), flags);
        Notification notice = new Notification.Builder(this, "link")
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("Hailing Frequency · Wi-Fi")
            .setContentText(text).setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open)
            .addAction(new Notification.Action.Builder(null, "Stop", stop).build()).build();
        startForeground(1, notice);
        show(text);
    }

    // Android can replace the Network object even if the phone returns to the same SSID.
    private void bindCurrentWifi(java.net.Socket socket) throws IOException {
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        Network wifi = cm.getActiveNetwork();
        NetworkCapabilities caps = wifi == null ? null : cm.getNetworkCapabilities(wifi);
        if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) {
            throw new java.net.NoRouteToHostException();
        }
        wifi.bindSocket(socket);
    }

    private void runLink(Object token) {
        String failure = "Link stopped. Tap Connect to retry.";
        try {
            try (BufferedReader ip = new BufferedReader(new InputStreamReader(getAssets().open("ip")));
                 InputStream cert = getAssets().open("desktop.der");
                 Link link = new Link(ip.readLine(), cert, this::bindCurrentWifi)) {
                synchronized (this) {
                    if (session != token) return;
                    active = link;
                }
                link.serve(() -> main.post(() -> {
                    if (session != token) return;
                    connected = true;
                    indicate("Wi-Fi link active · 30 min limit");
                }));
            }
        } catch (BindException busy) {
            failure = "Local port 18787 is busy";
        } catch (java.net.NoRouteToHostException missing) {
            failure = "No Wi-Fi route. Join the desktop's Wi-Fi without a VPN, then tap Connect.";
        } catch (java.net.SocketTimeoutException timeout) {
            failure = "Desktop timed out. Check the LAN radio and Wi-Fi, then tap Connect.";
        } catch (java.net.ConnectException refused) {
            failure = "Cannot connect to desktop. Start the LAN radio, then tap Connect.";
        } catch (SecurityException denied) {
            failure = "Android denied network access. Check app permissions.";
        } catch (SSLException | java.security.GeneralSecurityException invalid) {
            failure = "TLS check failed. Check the certificate and clock.";
        } catch (IOException network) {
            failure = "Network connection failed. Wait for Wi-Fi, then tap Connect.";
        } catch (Exception unavailable) {
            // Do not put endpoint or certificate details in Android logs.
        }
        failed(token, failure);
    }

    private void failed(Object token, String text) {
        main.post(() -> { if (session == token) finish(text); });
    }

    private synchronized void cleanup(String text) {
        session = null;
        main.removeCallbacksAndMessages(null);
        if (active != null) active.close();
        active = null;
        if (current == this) {
            current = null;
            show(text);
        }
    }

    private void finish(String text) {
        cleanup(text);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        cleanup("Disconnected");
        super.onDestroy();
    }
}
