package com.iot.simulator;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Module thu phát sóng vô tuyến tầm ngắn gắn trên UAV (Onboard Short-Range RF Transceiver).
 *
 * Khi UAV bay dọc hành trình:
 * 1. Quét beacon vô tuyến của các trạm cảm biến thực địa nằm trong bán kính phủ sóng (<= 95m).
 * 2. Thực hiện giao thức 2 pha (Pull -> Store Onboard SQLite -> ACK Sensor Node) để rút toàn bộ
 *    dữ liệu thật mà cảm biến đã đo và tích lũy trong bộ nhớ Flash.
 * 3. Đảm bảo không mất dữ liệu ngay cả khi đứt sóng RF giữa chừng.
 */
public class UavRadioClient {

    private static final Gson GSON = new Gson();

    public record NearbyBeacon(String deviceId, long zoneId, double latitude, double longitude,
                               double distanceMeters, int pendingRecords) {}

    public record PulledBatch(String deviceId, double distanceMeters,
                              List<Long> recordIds, List<SensorData> readings) {}

    private final String radioBaseUrl;
    private final HttpClient httpClient;

    public UavRadioClient(int radioPort) {
        this("http://127.0.0.1:" + radioPort);
    }

    public UavRadioClient(String radioBaseUrl) {
        this.radioBaseUrl = radioBaseUrl.endsWith("/")
                ? radioBaseUrl.substring(0, radioBaseUrl.length() - 1)
                : radioBaseUrl;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(2))
                .build();
    }

    /** Kiểm tra xem tiến trình Cụm Cảm Biến Thực Địa (--sensor-nodes) đã hoạt động trên cổng RF chưa. */
    public boolean isRadioMeshAlive() {
        try {
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(radioBaseUrl + "/radio/v1/health"))
                    .timeout(Duration.ofMillis(800))
                    .GET()
                    .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            return resp.statusCode() == 200 && resp.body() != null && resp.body().contains("RADIO_MESH_ONLINE");
        } catch (Exception e) {
            return false;
        }
    }

    /** Quét các trạm cảm biến đang nằm trong tầm phủ sóng RF của tọa độ UAV hiện tại. */
    public List<NearbyBeacon> discoverReachableBeacons(double uavLat, double uavLng, double radiusMeters, long zoneId) {
        return discoverReachableBeacons(uavLat, uavLng, radiusMeters, zoneId, false);
    }

    /** Quét các trạm cảm biến đang nằm trong tầm phủ sóng RF của tọa độ UAV hiện tại (có thể yêu cầu đo mới nếu trống). */
    public List<NearbyBeacon> discoverReachableBeacons(double uavLat, double uavLng, double radiusMeters, long zoneId, boolean includeFresh) {
        List<NearbyBeacon> result = new ArrayList<>();
        try {
            String url = String.format(Locale.US,
                    "%s/radio/v1/discover?lat=%.6f&lng=%.6f&radiusM=%.1f&zoneId=%d&includeFresh=%s",
                    radioBaseUrl, uavLat, uavLng, radiusMeters, zoneId, includeFresh);
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(url))
                    .timeout(Duration.ofSeconds(2))
                    .GET()
                    .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            if (resp.statusCode() != 200 || resp.body() == null) {
                return result;
            }
            JsonObject root = GSON.fromJson(resp.body(), JsonObject.class);
            if (root == null || !root.has("beacons") || !root.get("beacons").isJsonArray()) {
                return result;
            }
            for (JsonElement el : root.getAsJsonArray("beacons")) {
                JsonObject b = el.getAsJsonObject();
                result.add(new NearbyBeacon(
                        b.get("deviceId").getAsString(),
                        b.get("zoneId").getAsLong(),
                        b.get("latitude").getAsDouble(),
                        b.get("longitude").getAsDouble(),
                        b.get("distanceMeters").getAsDouble(),
                        b.get("pendingRecords").getAsInt()
                ));
            }
        } catch (Exception ignored) {
        }
        return result;
    }

    /** Kéo lô bản ghi cảm biến đang chờ trong bộ nhớ Flash của trạm thực địa (chưa xóa khỏi cảm biến cho tới khi ACK). */
    public PulledBatch pullSensorRecords(String uavId, String deviceId,
                                         double uavLat, double uavLng,
                                         double radiusMeters, int maxRecords) {
        return pullSensorRecordsInternal(uavId, deviceId, uavLat, uavLng, radiusMeters, maxRecords, false);
    }

    /** Kéo đúng 1 gói tin đo gần nhất trước khi gửi lên UAV, kèm danh sách ackRecordIds để dọn bộ đệm trạm cảm biến. */
    public PulledBatch pullLatestSensorRecord(String uavId, String deviceId,
                                              double uavLat, double uavLng,
                                              double radiusMeters) {
        return pullSensorRecordsInternal(uavId, deviceId, uavLat, uavLng, radiusMeters, 1, true);
    }

    private PulledBatch pullSensorRecordsInternal(String uavId, String deviceId,
                                                  double uavLat, double uavLng,
                                                  double radiusMeters, int maxRecords, boolean latestOnly) {
        try {
            JsonObject body = new JsonObject();
            body.addProperty("uavId", uavId);
            body.addProperty("deviceId", deviceId);
            body.addProperty("uavLat", uavLat);
            body.addProperty("uavLng", uavLng);
            body.addProperty("radiusM", radiusMeters);
            body.addProperty("limit", maxRecords);
            if (latestOnly) {
                body.addProperty("latestOnly", true);
            }

            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(radioBaseUrl + "/radio/v1/pull"))
                    .timeout(Duration.ofSeconds(2))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(GSON.toJson(body)))
                    .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            if (resp.statusCode() != 200 || resp.body() == null) {
                return null;
            }

            JsonObject root = GSON.fromJson(resp.body(), JsonObject.class);
            if (root == null || !root.has("records") || !root.get("records").isJsonArray()) {
                return null;
            }
            double distM = root.has("distanceMeters") ? root.get("distanceMeters").getAsDouble() : 0.0;
            List<Long> ids = new ArrayList<>();
            List<SensorData> readings = new ArrayList<>();
            for (JsonElement el : root.getAsJsonArray("records")) {
                JsonObject obj = el.getAsJsonObject();
                ids.add(obj.get("recordId").getAsLong());
                readings.add(GSON.fromJson(obj.get("data"), SensorData.class));
            }
            if (root.has("ackRecordIds") && root.get("ackRecordIds").isJsonArray()) {
                List<Long> ackIds = new ArrayList<>();
                for (JsonElement el : root.getAsJsonArray("ackRecordIds")) {
                    ackIds.add(el.getAsLong());
                }
                if (!ackIds.isEmpty()) {
                    ids = ackIds;
                }
            }
            return new PulledBatch(deviceId, distM, ids, readings);
        } catch (Exception e) {
            return null;
        }
    }

    /** Gửi xác nhận ACK sang nút cảm biến sau khi UAV đã ghi an toàn dữ liệu vào bộ nhớ Onboard của UAV. */
    public boolean acknowledgeRecords(String uavId, String deviceId, List<Long> recordIds) {
        if (recordIds == null || recordIds.isEmpty()) {
            return true;
        }
        try {
            JsonObject body = new JsonObject();
            body.addProperty("uavId", uavId);
            body.addProperty("deviceId", deviceId);
            JsonArray arr = new JsonArray();
            for (Long id : recordIds) {
                arr.add(id);
            }
            body.add("recordIds", arr);

            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(radioBaseUrl + "/radio/v1/ack"))
                    .timeout(Duration.ofSeconds(2))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(GSON.toJson(body)))
                    .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            return resp.statusCode() == 200;
        } catch (Exception e) {
            return false;
        }
    }
}
