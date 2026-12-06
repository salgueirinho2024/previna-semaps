package app.vercel.previna_semaps.twa;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.speech.tts.TextToSpeech;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.HashSet;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public final class TrackingService extends Service implements LocationListener {
    static volatile String status = "GPS parado";
    static final String RECORD_STAGE = "registrar_etapa";
    static final String[] STAGES = {"saida", "chegada_frente", "carregado", "chegada_usina", "descarga"};
    static final String[] LABELS = {"Saída", "Chegada à frente", "Carregamento concluído", "Chegada à usina", "Descarga concluída"};
    static volatile boolean active;
    static volatile int nextStage = -1;
    static volatile JSONObject tripInfo;
    static volatile Location lastLocation;
    static volatile String hazardAlert = "";
    static volatile String stageStatus = "";
    private final HashSet<Integer> warned = new HashSet<>();
    private TextToSpeech voice;
    private boolean voiceReady;
    private static final String CHANNEL = "viagem_gps";
    private static final String STOP = "parar_gps";
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private SQLiteOpenHelper storage;
    private LocationManager location;
    private String endpoint;
    private String code;
    private long lastPoint;
    private volatile boolean stopped;
    private volatile String rejection;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (RECORD_STAGE.equals(intent.getAction())) {
            if (endpoint == null || stopped) stopSelf();
            else worker.execute(() -> recordStage(intent.getIntExtra("index", -1)));
            return START_NOT_STICKY;
        }
        if (endpoint != null) {
            status = "GPS já está iniciado. Pare o GPS para trocar de viagem.";
            return START_NOT_STICKY;
        }

        endpoint = intent.getStringExtra("endpoint");
        code = intent.getStringExtra("code");
        tripInfo = null;
        nextStage = -1;
        lastLocation = null;
        stageStatus = "";
        hazardAlert = "";
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Localização da viagem", NotificationManager.IMPORTANCE_LOW));
        }
        PendingIntent open = PendingIntent.getActivity(this, 1, new Intent(this, DriverActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 2, new Intent(this, TrackingService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder notice = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Notification notification = notice.setSmallIcon(R.drawable.ic_notification_icon)
                .setContentTitle("GPS da viagem ativo").setContentText("Previna-Se Maps está registrando posições.")
                .setContentIntent(open).setOngoing(true).addAction(0, "Parar GPS", stop).build();
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(7, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(7, notification);
            storage = new SQLiteOpenHelper(this, "viagens-gps.sqlite", null, 2) {
                @Override public void onCreate(SQLiteDatabase db) {
                    db.execSQL("CREATE TABLE queued (id TEXT PRIMARY KEY, endpoint TEXT, code TEXT, payload TEXT)");
                    db.execSQL("CREATE INDEX queued_trip ON queued(endpoint,code)");
                    addTripTables(db);
                }
                @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
                    if (oldVersion < 2) addTripTables(db);
                }
            };
            location = (LocationManager) getSystemService(LOCATION_SERVICE);
            location.requestLocationUpdates(LocationManager.GPS_PROVIDER, 10000, 0, this);
            active = true;
            status = "Aguardando posição do GPS…";
            voice = new TextToSpeech(this, result -> {
                if (result == TextToSpeech.SUCCESS && voice != null && !stopped) {
                    voiceReady = voice.setLanguage(new Locale("pt", "BR")) >= TextToSpeech.LANG_AVAILABLE;
                }
            });
            worker.scheduleWithFixedDelay(() -> {
                if (tripInfo == null) loadTrip();
                sendQueued();
            }, 0, 10, TimeUnit.SECONDS);
        } catch (RuntimeException error) {
            rejection = "Não foi possível iniciar. Verifique permissões e localização.";
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    @Override public void onLocationChanged(Location point) {
        if (stopped || !point.hasAccuracy() || point.getAccuracy() > 500 ||
                Math.abs(System.currentTimeMillis() - point.getTime()) > 120000 ||
                point.getTime() - lastPoint < 9000) return;
        lastPoint = point.getTime();
        lastLocation = new Location(point);
        checkHazards(point);
        worker.execute(() -> {
            try {
                String id = UUID.randomUUID().toString();
                JSONObject payload = new JSONObject().put("id", id).put("at", point.getTime())
                        .put("lat", point.getLatitude()).put("lng", point.getLongitude())
                        .put("accuracy", point.getAccuracy());
                if (point.hasSpeed()) payload.put("speed", point.getSpeed());
                ContentValues row = new ContentValues();
                row.put("id", id);
                row.put("endpoint", endpoint);
                row.put("code", code);
                row.put("payload", payload.toString());
                storage.getWritableDatabase().insertOrThrow("queued", null, row);
            } catch (Exception error) {
                status = "Falha ao guardar posição no aparelho.";
            }
        });
    }

    private static void addTripTables(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE trip_cache (endpoint TEXT, code TEXT, payload TEXT, PRIMARY KEY(endpoint,code))");
        db.execSQL("CREATE TABLE stage_log (endpoint TEXT, code TEXT, stage TEXT, PRIMARY KEY(endpoint,code,stage))");
    }

    private void checkHazards(Location point) {
        JSONObject current = tripInfo;
        JSONObject route = current == null ? null : current.optJSONObject("route");
        JSONArray hazards = route == null ? null : route.optJSONArray("hazards");
        if (hazards == null || point.getAccuracy() > 60) {
            hazardAlert = "";
            return;
        }
        StringBuilder message = new StringBuilder();
        StringBuilder speech = new StringBuilder();
        float[] distance = new float[1];
        for (int index = 0; index < hazards.length(); index++) {
            JSONObject hazard = hazards.optJSONObject(index);
            JSONArray coords = hazard == null ? null : hazard.optJSONArray("coords");
            if (coords == null) continue;
            Location.distanceBetween(point.getLatitude(), point.getLongitude(), coords.optDouble(0), coords.optDouble(1), distance);
            if (distance[0] > 160) warned.remove(index);
            if (distance[0] <= 120) {
                String name = hazard.optString("name", "Ponto de atenção");
                if (message.length() > 0) message.append(" · ");
                message.append(name).append(" (").append(Math.round(distance[0])).append(" m)");
                if (warned.add(index)) speech.append(name).append(". ");
            }
        }
        hazardAlert = message.length() > 0 ? "Atenção: " + message : "";
        if (speech.length() > 0 && voiceReady) {
            voice.speak("Atenção. " + speech, TextToSpeech.QUEUE_FLUSH, null, UUID.randomUUID().toString());
        }
    }

    private void loadTrip() {
        if (stopped) return;
        HttpURLConnection connection = null;
        try {
            SQLiteDatabase db = storage.getWritableDatabase();
            if (tripInfo == null) {
                try (Cursor row = db.rawQuery("SELECT payload FROM trip_cache WHERE endpoint=? AND code=?", new String[]{endpoint, code})) {
                    if (row.moveToFirst()) applyTrip(db, new JSONObject(row.getString(0)));
                }
            }
            connection = (HttpURLConnection) new URL(endpoint.substring(0, endpoint.length() - "/api/gps".length()) + "/api/driver/trip").openConnection();
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(6000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Authorization", "Bearer " + code);
            int response = connection.getResponseCode();
            if (response == 401 || response == 410) {
                rejection = response == 410 ? "Viagem encerrada na central." : "Código de viagem inválido.";
                stopSelf();
                return;
            }
            if (response != 200) return;
            JSONObject received;
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int size;
                while ((size = input.read(buffer)) != -1) {
                    bytes.write(buffer, 0, size);
                    if (bytes.size() > 2000000) throw new java.io.IOException("Rotograma acima do limite.");
                }
                received = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            }
            ContentValues row = new ContentValues();
            row.put("endpoint", endpoint);
            row.put("code", code);
            row.put("payload", received.toString());
            db.insertWithOnConflict("trip_cache", null, row, SQLiteDatabase.CONFLICT_REPLACE);
            applyTrip(db, received);
        } catch (Exception error) {
            if (tripInfo == null) stageStatus = "Conecte-se à central para carregar a viagem pela primeira vez.";
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void applyTrip(SQLiteDatabase db, JSONObject received) {
        JSONArray events = received.optJSONArray("events");
        if (events != null) {
            for (int index = 0; index < events.length(); index++) {
                JSONObject event = events.optJSONObject(index);
                if (event != null) rememberStage(db, event.optString("stage"));
            }
        }
        tripInfo = received;
        refreshNextStage(db);
        if (nextStage == 0 && !stopped) recordStage(0);
    }

    private void rememberStage(SQLiteDatabase db, String stage) {
        ContentValues row = new ContentValues();
        row.put("endpoint", endpoint);
        row.put("code", code);
        row.put("stage", stage);
        db.insertWithOnConflict("stage_log", null, row, SQLiteDatabase.CONFLICT_IGNORE);
    }

    private void refreshNextStage(SQLiteDatabase db) {
        int index = 0;
        for (; index < STAGES.length; index++) {
            try (Cursor row = db.rawQuery("SELECT stage FROM stage_log WHERE endpoint=? AND code=? AND stage=?",
                    new String[]{endpoint, code, STAGES[index]})) {
                if (!row.moveToFirst()) break;
            }
        }
        nextStage = index;
        stageStatus = index == STAGES.length ? "Todas as etapas foram registradas no aparelho." : "Próxima etapa: " + LABELS[index];
    }

    private void recordStage(int index) {
        if (stopped || tripInfo == null || index < 0 || index >= STAGES.length || index != nextStage) return;
        try {
            SQLiteDatabase db = storage.getWritableDatabase();
            ContentValues row = new ContentValues();
            row.put("id", UUID.randomUUID().toString());
            row.put("endpoint", endpoint);
            row.put("code", code);
            row.put("payload", new JSONObject().put("stage", STAGES[index]).put("at", System.currentTimeMillis()).toString());
            db.beginTransaction();
            try {
                db.insertOrThrow("queued", null, row);
                rememberStage(db, STAGES[index]);
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            refreshNextStage(db);
            sendQueued();
        } catch (Exception error) {
            stageStatus = "Falha ao registrar etapa no aparelho.";
        }
    }

    private void sendQueued() {
        if (stopped) return;
        HttpURLConnection connection = null;
        try {
            SQLiteDatabase db = storage.getWritableDatabase();
            JSONArray batch = new JSONArray();
            ArrayList<String> ids = new ArrayList<>();
            String[] trip = { endpoint, code };
            try (Cursor rows = db.rawQuery("SELECT id,payload FROM queued WHERE endpoint=? AND code=? ORDER BY rowid LIMIT 100", trip)) {
                while (rows.moveToNext()) {
                    ids.add(rows.getString(0));
                    batch.put(new JSONObject(rows.getString(1)));
                }
            }
            if (ids.isEmpty()) return;

            connection = (HttpURLConnection) new URL(endpoint).openConnection();
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Authorization", "Bearer " + code);
            connection.setDoOutput(true);
            try (java.io.OutputStream output = connection.getOutputStream()) {
                output.write(batch.toString().getBytes(StandardCharsets.UTF_8));
            }

            int response = connection.getResponseCode();
            if (response == 200) {
                db.beginTransaction();
                try {
                    for (String id : ids) db.delete("queued", "id=?", new String[]{ id });
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
                status = "GPS ativo · posições enviadas à central.";
            } else if (response == 401 || response == 410 || response == 422) {
                rejection = response == 410 ? "Viagem encerrada na central."
                        : response == 401 ? "Código de viagem inválido."
                        : "A central recusou o lote. Confira a data e hora do aparelho.";
                stopSelf();
            } else {
                status = "Central indisponível · posições guardadas neste aparelho.";
            }
        } catch (Exception error) {
            status = "Sem conexão com a central · posições guardadas neste aparelho.";
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    @Override public void onStatusChanged(String provider, int state, Bundle extras) {}
    @Override public void onProviderEnabled(String provider) { status = "Aguardando posição do GPS…"; }
    @Override public void onProviderDisabled(String provider) { status = "GPS desligado no aparelho."; }

    @Override public void onDestroy() {
        stopped = true;
        active = false;
        if (voice != null) voice.shutdown();
        nextStage = -1;
        tripInfo = null;
        lastLocation = null;
        stageStatus = "";
        hazardAlert = "";
        if (location != null) location.removeUpdates(this);
        worker.execute(() -> {
            if (storage != null) storage.close();
            nextStage = -1;
            tripInfo = null;
            lastLocation = null;
            stageStatus = "";
            hazardAlert = "";
            status = rejection == null ? "GPS parado. Posições pendentes serão enviadas ao retomar esta viagem." : rejection;
        });
        worker.shutdown();
        super.onDestroy();
    }
}
