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
    static final class InvalidLink extends IOException {}

    private DispatchClient() {}

    static JSONObject assignment(String base, String key) throws IOException, JSONException {
        HttpURLConnection connection = (HttpURLConnection) new URL(base + "/api/driver/assignment").openConnection();
        try {
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(6000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Authorization", "Bearer " + key);
            int response = connection.getResponseCode();
            if (response == 401) throw new InvalidLink();
            if (response != 200) throw new IOException("Consulta da rota falhou: " + response);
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
