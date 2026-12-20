package com.scrabblelan.app;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.google.zxing.integration.android.IntentIntegrator;
import com.google.zxing.integration.android.IntentResult;

/**
 * Home screen: scan the QR code shown on the laptop's host board.
 *  - "Scan to join" QR   (…/join?room=ABCD)     → this device becomes a private tile rack
 *  - "Mirror the board" QR (…/spectate?room=ABCD) → this device shows the shared board full-screen
 * Devices without a camera (Android TV) can type the address + room code instead.
 */
public class MainActivity extends Activity {

    static final String PREFS = "scrabblelan";
    private static final int BG = Color.parseColor("#0B1020");
    private static final int PANEL = Color.parseColor("#1B2440");
    private static final int ACCENT = Color.parseColor("#F5B941");
    private static final int MUTED = Color.parseColor("#8B95B5");

    private EditText addressInput;
    private EditText roomInput;
    private SharedPreferences prefs;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        setContentView(buildUi());
    }

    private int dp(float v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private View buildUi() {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        scroll.setFillViewport(true);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        col.setPadding(dp(24), dp(32), dp(24), dp(32));
        scroll.addView(col);

        TextView title = text("SCRABBLE LAN", 34, Color.WHITE, true);
        col.addView(title);
        TextView sub = text("Laptop runs the board · phones are the racks", 14, MUTED, false);
        sub.setPadding(0, dp(4), 0, dp(28));
        col.addView(sub);

        boolean hasCamera = getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY);
        if (hasCamera) {
            Button scan = button("📷  Scan QR code", true);
            scan.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
            scan.setMinHeight(dp(72));
            scan.setOnClickListener(v -> startScan());
            col.addView(scan, fullWidth());

            TextView how = text(
                "• Scan “Scan to join” to play from this device.\n" +
                "• Scan “Mirror the board” (on the laptop lobby or in Host controls ☰) " +
                "to show the board on this screen — great for a tablet or TV box.", 14, MUTED, false);
            how.setGravity(Gravity.START);
            how.setPadding(dp(4), dp(14), dp(4), dp(28));
            col.addView(how, fullWidth());
        }

        String last = prefs.getString("lastUrl", null);
        if (last != null) {
            Button resume = button("↻  Reopen last game (" + Uri.parse(last).getQueryParameter("room") + ")", false);
            resume.setOnClickListener(v -> openGame(last));
            col.addView(resume, fullWidth());
            space(col, 24);
        }

        // Manual entry
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(18), dp(18), dp(18), dp(18));
        card.setBackground(rounded(PANEL, 18));
        col.addView(card, fullWidth());

        card.addView(text(hasCamera ? "No camera handy? Type it in" : "Enter the address shown on the laptop", 16, Color.WHITE, true));
        space(card, 10);
        card.addView(label("Laptop address (shown under the QR code)"));
        addressInput = input("192.168.1.20:3000", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        addressInput.setText(prefs.getString("address", ""));
        card.addView(addressInput, fullWidth());
        space(card, 10);
        card.addView(label("Room code"));
        roomInput = input("ABCD", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        roomInput.setFilters(new InputFilter[]{new InputFilter.LengthFilter(4), new InputFilter.AllCaps()});
        roomInput.setText(prefs.getString("room", ""));
        card.addView(roomInput, fullWidth());
        space(card, 14);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        Button mirror = button("📺  Mirror board", false);
        Button play = button("🎮  Join as player", true);
        mirror.setOnClickListener(v -> manual("spectate"));
        play.setOnClickListener(v -> manual("join"));
        LinearLayout.LayoutParams half = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        half.setMargins(0, 0, dp(6), 0);
        row.addView(mirror, half);
        LinearLayout.LayoutParams half2 = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        half2.setMargins(dp(6), 0, 0, 0);
        row.addView(play, half2);
        card.addView(row, fullWidth());

        TextView foot = text("Your device must be on the same Wi-Fi as the laptop. No internet needed.", 12, MUTED, false);
        foot.setPadding(0, dp(24), 0, 0);
        col.addView(foot);

        if (!hasCamera) addressInput.requestFocus();
        return scroll;
    }

    // ───────────── actions ─────────────
    private void startScan() {
        IntentIntegrator ii = new IntentIntegrator(this);
        ii.setDesiredBarcodeFormats(IntentIntegrator.QR_CODE);
        ii.setPrompt("Point at the QR code on the laptop screen");
        ii.setBeepEnabled(false);
        ii.setOrientationLocked(false);
        ii.initiateScan();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        IntentResult r = IntentIntegrator.parseActivityResult(requestCode, resultCode, data);
        if (r != null) {
            if (r.getContents() != null) handleScanned(r.getContents().trim());
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private void handleScanned(String contents) {
        Uri u = Uri.parse(contents);
        String scheme = u.getScheme();
        String path = u.getPath() == null ? "" : u.getPath();
        boolean ok = ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                && u.getHost() != null
                && (path.startsWith("/join") || path.startsWith("/play") || path.startsWith("/spectate") || path.startsWith("/host"));
        if (!ok) {
            toast("That QR code isn't a Scrabble LAN code.");
            return;
        }
        // Remember for manual entry / TV
        String room = u.getQueryParameter("room");
        prefs.edit().putString("address", u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : "")).apply();
        if (room != null) prefs.edit().putString("room", room).apply();
        // A scanned "/host" link means this screen should only mirror (never create a second room)
        if (path.startsWith("/host")) contents = contents.replaceFirst("/host", "/spectate");
        openGame(contents);
    }

    private void manual(String mode) {
        String addr = addressInput.getText().toString().trim().replaceAll("^https?://", "").replaceAll("/.*$", "");
        String room = roomInput.getText().toString().trim().toUpperCase();
        if (addr.isEmpty()) { toast("Enter the laptop address, e.g. 192.168.1.20:3000"); return; }
        if (!addr.contains(":")) addr = addr + ":3000";
        if (room.length() != 4 && "spectate".equals(mode)) { toast("Enter the 4-letter room code"); return; }
        prefs.edit().putString("address", addr).putString("room", room).apply();
        String url = "http://" + addr + "/" + mode + (room.isEmpty() ? "" : "?room=" + room);
        openGame(url);
    }

    private void openGame(String url) {
        prefs.edit().putString("lastUrl", url).apply();
        Intent i = new Intent(this, GameActivity.class);
        i.putExtra(GameActivity.EXTRA_URL, url);
        startActivity(i);
    }

    // ───────────── tiny view helpers ─────────────
    private TextView text(String s, float sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }
    private TextView label(String s) {
        TextView t = text(s, 13, MUTED, false);
        t.setGravity(Gravity.START);
        t.setPadding(0, 0, 0, dp(4));
        return t;
    }
    private EditText input(String hint, int type) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setHintTextColor(Color.parseColor("#5A6480"));
        e.setTextColor(Color.WHITE);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        e.setInputType(type);
        e.setSingleLine(true);
        e.setPadding(dp(14), dp(12), dp(14), dp(12));
        e.setBackground(rounded(BG, 12));
        return e;
    }
    private Button button(String s, boolean primary) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextColor(primary ? Color.parseColor("#1A1205") : Color.WHITE);
        b.setBackground(rounded(primary ? ACCENT : Color.parseColor("#2A355A"), 14));
        b.setPadding(dp(12), dp(14), dp(12), dp(14));
        b.setFocusable(true);
        return b;
    }
    private GradientDrawable rounded(int color, float radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(radiusDp));
        return g;
    }
    private LinearLayout.LayoutParams fullWidth() {
        return new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    }
    private void space(LinearLayout parent, int dpH) {
        View v = new View(this);
        parent.addView(v, new LinearLayout.LayoutParams(1, dp(dpH)));
    }
    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_LONG).show(); }
}
