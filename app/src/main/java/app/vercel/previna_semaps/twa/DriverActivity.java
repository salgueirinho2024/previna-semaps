package app.vercel.previna_semaps.twa;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.net.URI;

public final class DriverActivity extends Activity {
    private EditText server;
    private EditText code;
    private TextView feedback;
    private TextView tripLabel;
    private TextView hazard;
    private Button stage;
    private TripRouteView route;
    private final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            feedback.setText(TrackingService.status + "\n" + TrackingService.stageStatus);
            org.json.JSONObject current = TrackingService.tripInfo;
            tripLabel.setText(current == null ? "" : current.optString("vehicle") + " · " + current.optString("destination"));
            hazard.setText(TrackingService.hazardAlert);
            int index = TrackingService.nextStage;
            boolean canRecord = index >= 0 && index < TrackingService.LABELS.length;
            stage.setEnabled(canRecord);
            stage.setText(canRecord ? "Registrar " + TrackingService.LABELS[index] : "Registrar etapa");
            route.update(current == null ? null : current.optJSONObject("route"), TrackingService.lastLocation);
            ui.postDelayed(this, 1500);
        }
    };

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        ScrollView scroll = new ScrollView(this);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int padding = (int) (24 * getResources().getDisplayMetrics().density);
        layout.setPadding(padding, padding * 2, padding, padding);
        layout.setBackgroundColor(Color.rgb(239, 246, 241));
        scroll.addView(layout);
        setContentView(scroll);

        TextView title = new TextView(this);
        title.setText("Previna-Se Maps");
        title.setTextSize(26);
        layout.addView(title);
        TextView subtitle = new TextView(this);
        subtitle.setText("Envio de localização da viagem");
        layout.addView(subtitle);
        server = field(layout, "Endereço HTTPS da central", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        server.setText(getPreferences(MODE_PRIVATE).getString("server", ""));
        code = field(layout, "Código da viagem", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        addButton(layout, "Iniciar ou retomar GPS", this::requestTracking);
        addButton(layout, "Parar GPS", () -> stopService(new Intent(this, TrackingService.class)));
        addButton(layout, "Abrir mapa de fazendas", () -> startActivity(new Intent(this, LauncherActivity.class)));
        feedback = new TextView(this);
        layout.addView(feedback);
        tripLabel = new TextView(this);
        layout.addView(tripLabel);
        stage = new Button(this);
        stage.setEnabled(false);
        stage.setOnClickListener(view -> {
            int index = TrackingService.nextStage;
            org.json.JSONObject selectedTrip = TrackingService.tripInfo;
            if (selectedTrip == null || index < 0 || index >= TrackingService.LABELS.length) return;
            new android.app.AlertDialog.Builder(this)
                    .setMessage("Confirmar etapa: " + TrackingService.LABELS[index] + "?")
                    .setNegativeButton("Cancelar", null)
                    .setPositiveButton("Registrar", (dialog, which) -> {
                        if (TrackingService.nextStage == index && TrackingService.tripInfo == selectedTrip) {
                            startService(new Intent(this, TrackingService.class)
                                    .setAction(TrackingService.RECORD_STAGE).putExtra("index", index));
                        }
                    }).show();
        });
        layout.addView(stage);
        hazard = new TextView(this);
        hazard.setTextColor(Color.rgb(129, 65, 0));
        layout.addView(hazard);
        route = new TripRouteView(this);
        route.setVisibility(android.view.View.GONE);
        layout.addView(route, ViewGroup.LayoutParams.MATCH_PARENT, padding * 11);
    }

    private EditText field(LinearLayout layout, String label, int type) {
        TextView text = new TextView(this);
        text.setText(label);
        layout.addView(text);
        EditText input = new EditText(this);
        input.setHint(label);
        input.setSingleLine();
        input.setInputType(type);
        layout.addView(input, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        return input;
    }

    private void addButton(LinearLayout layout, String label, Runnable action) {
        Button button = new Button(this);
        button.setText(label);
        button.setOnClickListener(view -> action.run());
        layout.addView(button, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private void requestTracking() {
        String endpoint = server.getText().toString().trim();
        String tripCode = code.getText().toString().trim();
        try {
            URI uri = URI.create(endpoint);
            boolean localPilot = BuildConfig.DEBUG && "http".equalsIgnoreCase(uri.getScheme())
                    && "127.0.0.1".equals(uri.getHost());
            if ((!localPilot && !"https".equalsIgnoreCase(uri.getScheme())) || uri.getHost() == null ||
                    uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null ||
                    (!uri.getPath().isEmpty() && !"/".equals(uri.getPath()))) {
                throw new IllegalArgumentException();
            }
        } catch (IllegalArgumentException error) {
            TrackingService.status = "Informe o endereço HTTPS da central, sem caminho adicional.";
            return;
        }
        if (!tripCode.matches("[A-Za-z0-9_-]{32}")) {
            TrackingService.status = "Informe o código de viagem criado na central.";
            return;
        }
        if (Build.VERSION.SDK_INT >= 23 && checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, 1);
            return;
        }
        LocationManager location = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (!location.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
            TrackingService.status = "Ative a localização do aparelho para iniciar.";
            return;
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2);
            return;
        }

        getPreferences(MODE_PRIVATE).edit().putString("server", endpoint).apply();
        Intent intent = new Intent(this, TrackingService.class)
                .putExtra("endpoint", endpoint.replaceFirst("/$", "") + "/api/gps")
                .putExtra("code", tripCode);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
        else startService(intent);
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request, permissions, grants);
        if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) requestTracking();
        else TrackingService.status = request == 1
                ? "Autorize a localização precisa para iniciar."
                : "Autorize as notificações para manter o aviso de GPS ativo.";
    }

    @Override protected void onResume() {
        super.onResume();
        ui.post(refresh);
    }

    @Override protected void onPause() {
        ui.removeCallbacks(refresh);
        super.onPause();
    }
}
