package app.vercel.previna_semaps.twa;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.location.Location;
import android.view.View;
import org.json.JSONArray;
import org.json.JSONObject;

final class TripRouteView extends View {
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private JSONObject route;
    private Location position;
    private double minLat, minLng, maxLat, maxLng, longitudeScale, scale;
    private Path path;

    TripRouteView(Context context) {
        super(context);
        setContentDescription("Esquema do rotograma. Linha verde do trajeto, pontos laranja de atenção e ponto azul do GPS.");
    }

    void update(JSONObject value, Location lastFix) {
        if (route != value) {
            route = value;
            path = null;
            setVisibility(value == null ? GONE : VISIBLE);
        }
        if (position != lastFix || path == null) {
            position = lastFix;
            invalidate();
        }
    }

    @Override protected void onSizeChanged(int w, int h, int oldW, int oldH) {
        path = null;
    }

    private void computePath(JSONArray lines) {
        minLat = minLng = Double.POSITIVE_INFINITY;
        maxLat = maxLng = Double.NEGATIVE_INFINITY;
        for (int i = 0; i < lines.length(); i++) {
            JSONArray line = lines.optJSONArray(i);
            for (int j = 0; j < line.length(); j++) {
                JSONArray coords = line.optJSONArray(j);
                double lat = coords.optDouble(0);
                double lng = coords.optDouble(1);
                minLat = Math.min(minLat, lat);
                maxLat = Math.max(maxLat, lat);
                minLng = Math.min(minLng, lng);
                maxLng = Math.max(maxLng, lng);
            }
        }
        longitudeScale = Math.max(.01, Math.cos(Math.toRadians((minLat + maxLat) / 2)));
        scale = Math.min(getWidth() * .84 / Math.max(.00005, (maxLng - minLng) * longitudeScale),
                getHeight() * .84 / Math.max(.00005, maxLat - minLat));
        path = new Path();
        for (int i = 0; i < lines.length(); i++) {
            JSONArray line = lines.optJSONArray(i);
            for (int j = 0; j < line.length(); j++) {
                JSONArray coords = line.optJSONArray(j);
                float x = x(coords.optDouble(1));
                float y = y(coords.optDouble(0));
                if (j == 0) path.moveTo(x, y);
                else path.lineTo(x, y);
            }
        }
    }

    private float x(double lng) {
        return (float) (getWidth() / 2.0 + (lng - (minLng + maxLng) / 2) * longitudeScale * scale);
    }

    private float y(double lat) {
        return (float) (getHeight() / 2.0 - (lat - (minLat + maxLat) / 2) * scale);
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (route == null) return;
        JSONArray lines = route.optJSONArray("lines");
        if (lines == null || lines.length() == 0) return;
        if (path == null) computePath(lines);
        canvas.drawColor(Color.rgb(223, 235, 226));
        paint.setColor(Color.rgb(17, 104, 72));
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(5);
        canvas.drawPath(path, paint);
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(Color.rgb(181, 99, 0));
        JSONArray hazards = route.optJSONArray("hazards");
        if (hazards != null) {
            for (int i = 0; i < hazards.length(); i++) {
                JSONArray coords = hazards.optJSONObject(i).optJSONArray("coords");
                canvas.drawCircle(x(coords.optDouble(1)), y(coords.optDouble(0)), 7, paint);
            }
        }
        if (position != null) {
            paint.setColor(Color.rgb(20, 105, 211));
            canvas.drawCircle(x(position.getLongitude()), y(position.getLatitude()), 9, paint);
        }
    }
}
