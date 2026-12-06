package app.vercel.previna_semaps.twa;

import android.annotation.SuppressLint;
import android.content.Context;
import android.location.Location;
import android.util.Base64;
import android.view.View;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

@SuppressLint("SetJavaScriptEnabled")
final class TripMapView extends WebView {
    private boolean ready;
    private JSONObject route;
    private Location fix;

    TripMapView(Context context) {
        super(context);
        setContentDescription("Mapa do rotograma com posição atual");
        getSettings().setJavaScriptEnabled(true);
        getSettings().setAllowFileAccess(false);
        getSettings().setAllowContentAccess(false);
        setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) { return true; }
            @Override public void onPageFinished(WebView view, String url) {
                ready = true;
                renderRoute();
                renderFix();
            }
        });
        setOnTouchListener((view, event) -> {
            int action = event.getActionMasked();
            if (getParent() != null) getParent().requestDisallowInterceptTouchEvent(
                    action != android.view.MotionEvent.ACTION_UP && action != android.view.MotionEvent.ACTION_CANCEL);
            return false;
        });
        setVisibility(View.GONE);
        loadUrl("file:///android_asset/map/trip.html");
    }

    void update(JSONObject plan, Location position) {
        if (route != plan) {
            route = plan;
            setVisibility(plan == null ? View.GONE : View.VISIBLE);
            if (ready && plan != null) {
                post(() -> { renderRoute(); renderFix(); });
            }
        }
        if (fix != position) {
            fix = position;
            if (ready) renderFix();
        }
    }

    private void renderRoute() {
        if (route == null) return;
        String encoded = Base64.encodeToString(route.toString().getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
        evaluateJavascript("showRoute(" + JSONObject.quote(encoded) + ")", null);
    }

    private void renderFix() {
        if (fix == null) {
            evaluateJavascript("showFix(null,null)", null);
            return;
        }
        evaluateJavascript("showFix(" + fix.getLatitude() + "," + fix.getLongitude() + ")", null);
    }
}
