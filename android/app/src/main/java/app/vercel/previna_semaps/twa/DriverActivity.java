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
    private Button start;
    private TextView dispatchStatus;
    private org.json.JSONObject assignment;
    private String trackingEndpoint;
    private String trackingCode;
    private String pairedEndpoint;
    private String pairedCode;
    private String vehicleName = "";
    private long lastCheck;
    private boolean fetching;
    private boolean visible;
    private int pairingVersion;
    private final java.util.concurrent.ExecutorService network =
            java.util.concurrent.Executors.newSingleThreadExecutor();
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
            String destination = assignment == null ? "" : " · " + assignment.optString("destination");
            tripLabel.setText(current == null ? vehicleName + destination : current.optString("vehicle") + " · " + current.optString("destination"));
            start.setEnabled(assignment != null && !TrackingService.active);
            if (pairedCode != null && !fetching && android.os.SystemClock.elapsedRealtime() - lastCheck >= 10000) {
                fetchAssignment();
            }
            hazard.setText(TrackingService.hazardAlert);
            int index = TrackingService.nextStage;
            boolean canRecord = index >= 0 && index < TrackingService.LABELS.length;
            stage.setEnabled(canRecord);
            stage.setText(canRecord ? "Registrar " + TrackingService.LABELS[index] : "Registrar etapa");
            org.json.JSONObject displayed = current == null ? assignment : current;
            route.update(displayed == null ? null : displayed.optJSONObject("route"), TrackingService.lastLocation);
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
        subtitle.setText("Rotas enviadas pela Central de Frota");
        layout.addView(subtitle);
        server = field(layout, "Endereço HTTPS da central", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        pairedEndpoint = getPreferences(MODE_PRIVATE).getString("dispatchServer", null);
        pairedCode = getPreferences(MODE_PRIVATE).getString("dispatchKey", null);
        server.setText(pairedEndpoint == null ? "https://previna-semaps.vercel.app" : pairedEndpoint);
        code = field(layout, "Código de vínculo do canavieiro", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        addButton(layout, "Vincular celular ao canavieiro", this::pair);
        dispatchStatus = new TextView(this);
        dispatchStatus.setText(pairedCode == null ? "Peça o código de vínculo à central. O vínculo é feito uma vez." : "Consultando rotas da central…");
        layout.addView(dispatchStatus);
        start = new Button(this);
        start.setText("Iniciar viagem atribuída");
        start.setEnabled(false);
        start.setOnClickListener(view -> {
            if (assignment == null || TrackingService.active) return;
            trackingEndpoint = pairedEndpoint;
            trackingCode = assignment.optString("code");
            requestTracking();
        });
        layout.addView(start);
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

    private String validateEndpoint(String endpoint) {
        URI uri = URI.create(endpoint);
        boolean localPilot = BuildConfig.DEBUG && "http".equalsIgnoreCase(uri.getScheme())
                && "127.0.0.1".equals(uri.getHost());
        if ((!localPilot && !"https".equalsIgnoreCase(uri.getScheme())) || uri.getHost() == null ||
                uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null ||
                (!uri.getPath().isEmpty() && !"/".equals(uri.getPath()))) throw new IllegalArgumentException();
        return endpoint.replaceFirst("/$", "");
    }

    private void pair() {
        if (TrackingService.active) {
            dispatchStatus.setText("Encerre o GPS atual antes de trocar o vínculo.");
            return;
        }
        try {
            String endpoint = validateEndpoint(server.getText().toString().trim());
            String key = code.getText().toString().trim();
            if (!key.matches("[A-Za-z0-9_-]{32}")) throw new IllegalArgumentException();
            pairedEndpoint = endpoint;
            pairedCode = key;
            assignment = null;
            vehicleName = "";
            pairingVersion++;
            fetching = false;
            code.setText("");
            dispatchStatus.setText("Confirmando vínculo com a central…");
            fetchAssignment();
        } catch (IllegalArgumentException error) {
            dispatchStatus.setText("Informe o endereço da central e o código de vínculo gerado para o canavieiro.");
        }
    }

    private void fetchAssignment() {
        if (!visible || pairedEndpoint == null || pairedCode == null || fetching) return;
        fetching = true;
        lastCheck = android.os.SystemClock.elapsedRealtime();
        String endpoint = pairedEndpoint;
        String key = pairedCode;
        int version = pairingVersion;
        network.execute(() -> {
            try {
                org.json.JSONObject result = DispatchClient.assignment(endpoint, key);
                runOnUiThread(() -> {
                    if (isDestroyed() || version != pairingVersion) return;
                    fetching = false;
                    vehicleName = result.optString("vehicle");
                    org.json.JSONObject received = result.optJSONObject("trip");
                    if (received == null || assignment == null || assignment.optInt("id") != received.optInt("id")) {
                        assignment = received;
                    }
                    getPreferences(MODE_PRIVATE).edit().putString("dispatchServer", endpoint)
                            .putString("dispatchKey", key).apply();
                    dispatchStatus.setText(assignment == null ? "Vinculado. Aguardando rota da central."
                            : "Rota recebida da central. Confira o destino e inicie a viagem.");
                });
            } catch (java.io.IOException | org.json.JSONException error) {
                runOnUiThread(() -> {
                    if (isDestroyed() || version != pairingVersion) return;
                    fetching = false;
                    if (error instanceof DispatchClient.InvalidLink) {
                        assignment = null;
                        vehicleName = "";
                        pairedCode = null;
                        getPreferences(MODE_PRIVATE).edit().remove("dispatchKey").apply();
                    }
                    dispatchStatus.setText(error instanceof DispatchClient.InvalidLink
                            ? "Código inválido ou substituído. Peça um novo vínculo à central."
                            : "Sem resposta da central. Tentando atualizar a rota…");
                });
            }
        });
    }

    private void requestTracking() {
        if (trackingEndpoint == null || trackingCode == null || assignment == null ||
                !trackingCode.equals(assignment.optString("code"))) return;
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

        Intent intent = new Intent(this, TrackingService.class)
                .putExtra("endpoint", trackingEndpoint + "/api/gps")
                .putExtra("code", trackingCode);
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
        visible = true;
        fetchAssignment();
        ui.post(refresh);
    }

    @Override protected void onDestroy() {
        network.shutdownNow();
        super.onDestroy();
    }

    @Override protected void onPause() {
        visible = false;
        ui.removeCallbacks(refresh);
        super.onPause();
    }
}
