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
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;


public final class DriverActivity extends Activity {
    private static final String CENTRAL = "https://previna-semaps.vercel.app";
    private EditText vehicleInput;
    private EditText passwordInput;
    private LinearLayout loginFields;
    private LinearLayout tripFields;
    private TextView fuelLabel;
    private Button loginButton;
    private Integer fuelPercent;
    private boolean sendingFuel;
    private Button start;
    private TextView dispatchStatus;
    private org.json.JSONObject assignment;
    private String trackingEndpoint;
    private String trackingCode;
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
    private TripMapView route;
    private final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            feedback.setText(TrackingService.status + "\n" + TrackingService.stageStatus);
            fuelLabel.setText(fuelPercent == null ? "Combustível: ainda não informado" : "Combustível informado: " + fuelPercent + "%");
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
        pairedCode = getPreferences(MODE_PRIVATE).getString("driverSession", null);
        loginFields = new LinearLayout(this);
        loginFields.setOrientation(LinearLayout.VERTICAL);
        layout.addView(loginFields);
        vehicleInput = field(loginFields, "Login do caminhão", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        vehicleInput.setText(getPreferences(MODE_PRIVATE).getString("vehicleLogin", ""));
        passwordInput = field(loginFields, "Senha", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        loginButton = addButton(loginFields, "Entrar", this::login);
        dispatchStatus = new TextView(this);
        dispatchStatus.setText(pairedCode == null ? "Use o login e a senha cadastrados pela central." : "Consultando rotas da central…");
        layout.addView(dispatchStatus);
        tripFields = new LinearLayout(this);
        tripFields.setOrientation(LinearLayout.VERTICAL);
        layout.addView(tripFields);
        tripLabel = new TextView(this);
        tripLabel.setTextSize(19);
        tripFields.addView(tripLabel);
        route = new TripMapView(this);
        tripFields.addView(route, ViewGroup.LayoutParams.MATCH_PARENT, padding * 15);
        fuelLabel = new TextView(this);
        tripFields.addView(fuelLabel);
        start = new Button(this);
        start.setText("Confirmar e iniciar viagem");
        start.setEnabled(false);
        start.setOnClickListener(view -> {
            if (assignment == null || TrackingService.active) return;
            trackingEndpoint = CENTRAL;
            trackingCode = assignment.optString("code");
            requestTracking();
        });
        tripFields.addView(start);
        feedback = new TextView(this);
        tripFields.addView(feedback);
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
        tripFields.addView(stage);
        hazard = new TextView(this);
        hazard.setTextColor(Color.rgb(129, 65, 0));
        tripFields.addView(hazard);
        addButton(tripFields, "Informar combustível", this::fuelDialog);
        addButton(tripFields, "Parar GPS", () -> stopService(new Intent(this, TrackingService.class)));
        addButton(tripFields, "Sair do caminhão", this::logout);
        updateLoginVisibility();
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

    private Button addButton(LinearLayout layout, String label, Runnable action) {
        Button button = new Button(this);
        button.setText(label);
        button.setOnClickListener(view -> action.run());
        layout.addView(button, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        return button;
    }

    private void updateLoginVisibility() {
        loginFields.setVisibility(pairedCode == null ? View.VISIBLE : View.GONE);
        tripFields.setVisibility(pairedCode == null ? View.GONE : View.VISIBLE);
    }

    private void login() {
        String vehicle = vehicleInput.getText().toString().trim();
        String password = passwordInput.getText().toString();
        if (vehicle.isEmpty() || password.isEmpty()) {
            dispatchStatus.setText("Informe login e senha do caminhão.");
            return;
        }
        loginButton.setEnabled(false);
        dispatchStatus.setText("Entrando…");
        network.execute(() -> {
            try {
                org.json.JSONObject result = DispatchClient.login(CENTRAL, vehicle, password);
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    pairedCode = result.optString("token");
                    vehicleName = result.optString("vehicle");
                    getPreferences(MODE_PRIVATE).edit().putString("driverSession", pairedCode)
                            .putString("vehicleLogin", vehicleName).apply();
                    passwordInput.setText("");
                    loginButton.setEnabled(true);
                    updateLoginVisibility();
                    dispatchStatus.setText("Consultando rotas da central…");
                    fetchAssignment();
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    loginButton.setEnabled(true);
                    int status = error instanceof DispatchClient.RequestError ? ((DispatchClient.RequestError) error).status : 0;
                    dispatchStatus.setText(status == 401 ? "Login ou senha do caminhão inválidos."
                            : status == 429 ? "Muitas tentativas. Aguarde 15 minutos."
                            : "Não foi possível entrar. Verifique a conexão e tente de novo.");
                });
            }
        });
    }

    private void logout() {
        stopService(new Intent(this, TrackingService.class));
        pairingVersion++;
        fetching = false;
        sendingFuel = false;
        pairedCode = null;
        fuelPercent = null;
        assignment = null;
        vehicleName = "";
        getPreferences(MODE_PRIVATE).edit().remove("driverSession").apply();
        updateLoginVisibility();
        dispatchStatus.setText("Informe login e senha do caminhão.");
    }

    private void fuelDialog() {
        if (sendingFuel || pairedCode == null) return;
        EditText input = new EditText(this);
        input.setHint("Percentual de 0 a 100");
        input.setInputType(InputType.TYPE_CLASS_NUMBER);
        android.app.AlertDialog dialog = new android.app.AlertDialog.Builder(this)
                .setTitle("Informar combustível")
                .setView(input)
                .setNegativeButton("Cancelar", null)
                .setPositiveButton("Enviar", null)
                .create();
        dialog.setOnShowListener(ignored -> dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(view -> {
                    try {
                        int percent = Integer.parseInt(input.getText().toString());
                        if (percent < 0 || percent > 100) throw new NumberFormatException();
                        dialog.dismiss();
                        reportFuel(percent);
                    } catch (NumberFormatException error) {
                        input.setError("Informe um valor entre 0 e 100.");
                    }
                }));
        dialog.show();
    }

    private void reportFuel(int percent) {
        String token = pairedCode;
        int version = pairingVersion;
        sendingFuel = true;
        network.execute(() -> {
            try {
                DispatchClient.reportFuel(CENTRAL, token, percent);
                runOnUiThread(() -> {
                    if (isDestroyed() || version != pairingVersion) return;
                    sendingFuel = false;
                    fuelPercent = percent;
                    android.widget.Toast.makeText(this, "Nível enviado à central", android.widget.Toast.LENGTH_SHORT).show();
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    if (isDestroyed() || version != pairingVersion) return;
                    sendingFuel = false;
                    android.widget.Toast.makeText(this, "Nível não enviado. Tente novamente com conexão.", android.widget.Toast.LENGTH_LONG).show();
                });
            }
        });
    }

    private void fetchAssignment() {
        if (!visible || pairedCode == null || fetching) return;
        fetching = true;
        lastCheck = android.os.SystemClock.elapsedRealtime();
        String key = pairedCode;
        int version = pairingVersion;
        network.execute(() -> {
            try {
                org.json.JSONObject result = DispatchClient.assignment(CENTRAL, key);
                runOnUiThread(() -> {
                    if (isDestroyed() || version != pairingVersion) return;
                    fetching = false;
                    vehicleName = result.optString("vehicle");
                    fuelPercent = result.isNull("fuelPercent") ? null : result.optInt("fuelPercent");
                    org.json.JSONObject received = result.optJSONObject("trip");
                    if (received == null || assignment == null || assignment.optInt("id") != received.optInt("id")) {
                        assignment = received;
                    }
                    dispatchStatus.setText(assignment == null ? "Vinculado. Aguardando rota da central."
                            : "Rota recebida da central. Confira o destino e inicie a viagem.");
                });
            } catch (java.io.IOException | org.json.JSONException error) {
                runOnUiThread(() -> {
                    if (isDestroyed() || version != pairingVersion) return;
                    fetching = false;
                    if (error instanceof DispatchClient.RequestError && ((DispatchClient.RequestError) error).status == 401) {
                        logout();
                        dispatchStatus.setText("Acesso do caminhão expirado ou alterado. Entre novamente.");
                    } else {
                        dispatchStatus.setText("Sem resposta da central. Tentando atualizar a rota…");
                    }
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
        route.destroy();
        super.onDestroy();
    }

    @Override protected void onPause() {
        visible = false;
        ui.removeCallbacks(refresh);
        super.onPause();
    }
}
