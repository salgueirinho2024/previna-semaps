package app.vercel.previna_semaps.twa;

import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

final class DispatchClient {
    static final class RequestError extends IOException {
        final int status;
        RequestError(int status) { this.status = status; }
    }

    private DispatchClient() {}

    static JSONObject login(String base, String vehicle, String password) throws IOException, JSONException {
        return request(base + "/api/driver/login", null, new JSONObject().put("vehicle", vehicle).put("password", password));
    }

    static JSONObject assignment(String base, String token) throws IOException, JSONException {
        return request(base + "/api/driver/assignment", token, null);
    }

    static void reportFuel(String base, String token, int percent) throws IOException, JSONException {
        request(base + "/api/driver/fuel", token, new JSONObject().put("percent", percent));
    }

    private static JSONObject request(String endpoint, String token, JSONObject payload) throws IOException, JSONException {
        HttpURLConnection connection = (HttpURLConnection) new URL(endpoint).openConnection();
        try {
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setInstanceFollowRedirects(false);
            if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
            if (payload != null) {
                connection.setRequestMethod("POST");
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setDoOutput(true);
                try (java.io.OutputStream output = connection.getOutputStream()) {
                    output.write(payload.toString().getBytes(StandardCharsets.UTF_8));
                }
            }
            int response = connection.getResponseCode();
            if (response != 200) throw new RequestError(response);
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int size;
                while ((size = input.read(buffer)) != -1) {
                    bytes.write(buffer, 0, size);
                    if (bytes.size() > 2000000) throw new IOException("Rotograma acima do limite.");
                }
                return new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }
}
