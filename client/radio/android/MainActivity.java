package radio;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.*;

public final class MainActivity extends Activity {
    private static final String URL = "http://127.0.0.1:18787/phone";
    private TextView status, help;
    private Button connect, open, stop;
    private boolean launch;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER);
        int pad = (int)(24 * getResources().getDisplayMetrics().density);
        column.setPadding(pad, pad, pad, pad);
        TextView title = new TextView(this);
        title.setText("Hailing Frequency");
        title.setTextSize(26);
        column.addView(title);
        status = new TextView(this);
        status.setGravity(Gravity.CENTER);
        status.setTextSize(18);
        status.setPadding(0, pad, 0, pad);
        column.addView(status);
        connect = new Button(this);
        connect.setText("Connect");
        connect.setOnClickListener(v -> {
            launch = true;
            connect.setEnabled(false);
            startForegroundService(new Intent(this, LinkService.class));
        });
        column.addView(connect);
        open = new Button(this);
        open.setText("Open Chrome");
        open.setOnClickListener(v -> openChrome());
        column.addView(open);
        stop = new Button(this);
        stop.setText("Stop");
        stop.setOnClickListener(v -> LinkService.stopLink());
        column.addView(stop);
        help = new TextView(this);
        help.setGravity(Gravity.CENTER);
        help.setPadding(0, pad, 0, 0);
        help.setTextIsSelectable(true);
        column.addView(help);
        setContentView(column);
    }

    @Override protected void onResume() {
        super.onResume();
        LinkService.screen = this;
        refresh();
    }

    @Override protected void onPause() {
        launch = false;
        if (LinkService.screen == this) LinkService.screen = null;
        super.onPause();
    }

    void refresh() {
        boolean running = LinkService.running();
        boolean ready = LinkService.ready();
        status.setText(LinkService.message);
        connect.setEnabled(!running);
        stop.setEnabled(running);
        open.setEnabled(ready);
        help.setText(ready ? "Chrome address\n" + URL : "Join the desktop’s Wi-Fi and start the LAN radio.\nThe link stops after 30 minutes.");
        if (ready && launch) openChrome();
    }

    private void openChrome() {
        launch = false;
        if (!LinkService.ready()) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(URL)).setPackage("com.android.chrome"));
        } catch (ActivityNotFoundException unavailable) {
            help.setText("Open this address manually in Chrome:\n" + URL);
        }
    }
}
