package com.scrabblelan.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;

/**
 * Full-screen WebView onto the laptop's game server.
 *  - /spectate → board mirror, landscape, screen kept on
 *  - /join, /play → tile rack controller, portrait, screen kept on, real haptics
 * localStorage is persistent, so the web client's auto-reconnect works exactly as in a browser.
 */
public class GameActivity extends Activity {

    public static final String EXTRA_URL = "url";

    private WebView web;
    private LinearLayout errorView;
    private TextView errorText;
    private String url;
    private boolean mirror;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        url = getIntent().getStringExtra(EXTRA_URL);
        if (url == null) { finish(); return; }
        String path = Uri.parse(url).getPath();
        mirror = path != null && path.startsWith("/spectate");

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setRequestedOrientation(mirror
                ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                : ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0B1020"));

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // lets the mirror play the synthesized foley
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " ScrabbleLAN-Android/1.0");
        web.setBackgroundColor(Color.parseColor("#0B1020"));
        web.addJavascriptInterface(new NativeBridge(this), "ScrabbleNative");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return false; // keep everything (same LAN server) inside the app
            }

            @Override
            public void onPageFinished(WebView view, String u) {
                // Route the web app's navigator.vibrate() to the real vibrator.
                view.evaluateJavascript(
                        "(function(){try{navigator.vibrate=function(p){ScrabbleNative.vibrate(JSON.stringify(p));return true;};}catch(e){}})();",
                        null);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) showError(err.getDescription().toString());
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        errorView = buildErrorView();
        errorView.setVisibility(View.GONE);
        root.addView(errorView, new FrameLayout.LayoutParams(-1, -1));

        setContentView(root);
        goImmersive();
        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(url);
    }

    private int dp(float v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private LinearLayout buildErrorView() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(28), dp(28), dp(28), dp(28));
        box.setBackgroundColor(Color.parseColor("#0B1020"));
        TextView t = new TextView(this);
        t.setText("Can't reach the laptop");
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setGravity(Gravity.CENTER);
        box.addView(t);
        errorText = new TextView(this);
        errorText.setTextColor(Color.parseColor("#8B95B5"));
        errorText.setGravity(Gravity.CENTER);
        errorText.setPadding(0, dp(10), 0, dp(20));
        box.addView(errorText);
        Button retry = new Button(this);
        retry.setText("Retry");
        retry.setOnClickListener(v -> { errorView.setVisibility(View.GONE); web.loadUrl(url); });
        box.addView(retry);
        Button back = new Button(this);
        back.setText("Scan a different code");
        back.setOnClickListener(v -> finish());
        box.addView(back);
        return box;
    }

    private void showError(String detail) {
        errorText.setText("Make sure this device is on the same Wi-Fi as the laptop, the server is running, " +
                "and the laptop firewall allows Node.js.\n\n" + url + "\n(" + detail + ")");
        errorView.setVisibility(View.VISIBLE);
    }

    @SuppressWarnings("deprecation")
    private void goImmersive() {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            w.setDecorFitsSystemWindows(false);
            WindowInsetsController c = w.getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            w.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) goImmersive();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        new AlertDialog.Builder(this)
                .setTitle(mirror ? "Stop mirroring?" : "Leave the game screen?")
                .setMessage(mirror ? null : "Your seat is saved — reopen the app or scan again to jump back in.")
                .setPositiveButton("Leave", (d, w) -> finish())
                .setNegativeButton("Stay", null)
                .show();
    }

    @Override protected void onPause() { super.onPause(); if (web != null) web.onPause(); }
    @Override protected void onResume() { super.onResume(); if (web != null) web.onResume(); }
    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); if (web != null) web.saveState(out); }
    @Override protected void onDestroy() {
        if (web != null) { web.removeJavascriptInterface("ScrabbleNative"); web.destroy(); }
        super.onDestroy();
    }

    /** Only capability exposed to the page: vibration. */
    static class NativeBridge {
        private final Vibrator vibrator;
        NativeBridge(Context ctx) { vibrator = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE); }

        @JavascriptInterface
        public void vibrate(String json) {
            if (vibrator == null || !vibrator.hasVibrator() || json == null) return;
            try {
                long[] timings;
                String t = json.trim();
                if (t.startsWith("[")) {
                    JSONArray a = new JSONArray(t);
                    int n = Math.min(a.length(), 20);
                    timings = new long[n + 1];
                    timings[0] = 0; // start immediately; then on/off/on…
                    for (int i = 0; i < n; i++) timings[i + 1] = Math.max(0, Math.min(2000, a.optLong(i)));
                } else {
                    timings = new long[]{0, Math.max(0, Math.min(2000, Long.parseLong(t)))};
                }
                if (Build.VERSION.SDK_INT >= 26) vibrator.vibrate(VibrationEffect.createWaveform(timings, -1));
                else vibrator.vibrate(timings, -1);
            } catch (Exception ignored) { }
        }
    }
}
