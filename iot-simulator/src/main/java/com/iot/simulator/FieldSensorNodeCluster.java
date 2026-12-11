package com.iot.simulator;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.sql.*;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Cụm nút cảm biến nông nghiệp tự hành ngoài thực địa (Autonomous Field Sensor Cluster).
 *
 * Kiến trúc thực tế tách biệt hoàn toàn với UAV và Backend:
 * - Mỗi trạm cảm biến tự đo đạc vi khí hậu định kỳ theo vị trí địa lý và lưu vào bộ nhớ
 *   Flash cục bộ (SQLite: bảng sensor_node_buffer).
 * - Các nút cảm biến KHÔNG có kết nối Internet/MQTT tới Broker trung tâm và KHÔNG gọi HTTP lên Backend.
 * - Chỉ phát tín hiệu vô tuyến tầm ngắn (mô phỏng transceiver LoRa / IEEE 802.15.4 qua cổng RF cục bộ).
 * - Chỉ khi UAV bay vào đúng bán kính phủ sóng vật lý (Haversine <= RF Range), trạm cảm biến mới
 *   cho phép UAV kéo các bản ghi chưa thu thập và đánh dấu hoàn tất sau khi nhận gói ACK từ UAV.
 */
public class FieldSensorNodeCluster implements AutoCloseable {

    public static final int DEFAULT_RADIO_PORT = 19090;
    public static final double DEFAULT_RF_RANGE_METERS = 95.0;
    public static final String DEFAULT_SENSOR_DB = "sensor_nodes.db";

    private static final Gson GSON = new Gson();

    public static class SensorStationSpec {
        public final String deviceId;
        public final long farmId;
        public final long zoneId;
        public final double latitude;
        public final double longitude;

        public SensorStationSpec(String deviceId, long farmId, long zoneId, double latitude, double longitude) {
            this.deviceId = deviceId;
            this.farmId = farmId;
            this.zoneId = zoneId;
            this.latitude = latitude;
            this.longitude = longitude;
        }
    }

    public static class BufferedSensorRecord {
        public final long recordId;
        public final String deviceId;
        public final long zoneId;
        public final SensorData data;

        public BufferedSensorRecord(long recordId, String deviceId, long zoneId, SensorData data) {
            this.recordId = recordId;
            this.deviceId = deviceId;
            this.zoneId = zoneId;
            this.data = data;
        }
    }

    private final List<SensorStationSpec> stations;
    private final Map<String, SensorStationSpec> stationMap = new LinkedHashMap<>();
    private final Connection conn;
    private final int radioPort;
    private final int sampleIntervalSeconds;
    private final double anomalyProbability;

    private HttpServer radioServer;
    private ScheduledExecutorService samplerExecutor;
    private volatile long totalSampledRecords = 0;

    public FieldSensorNodeCluster(String sqlitePath,
                                  int radioPort,
                                  int sampleIntervalSeconds,
                                  List<SensorStationSpec> stations) throws SQLException {
        this(sqlitePath, radioPort, sampleIntervalSeconds, 0.0, stations);
    }

    public FieldSensorNodeCluster(String sqlitePath,
                                  int radioPort,
                                  int sampleIntervalSeconds,
                                  double anomalyProbability,
                                  List<SensorStationSpec> customStations) throws SQLException {
        this.radioPort = radioPort;
        this.sampleIntervalSeconds = Math.max(1, sampleIntervalSeconds);
        this.anomalyProbability = Math.max(0.0, Math.min(1.0, anomalyProbability));
        this.stations = (customStations != null && !customStations.isEmpty())
                ? new ArrayList<>(customStations)
                : buildDefaultFieldStations();
        for (SensorStationSpec spec : this.stations) {
            this.stationMap.put(spec.deviceId.toUpperCase(), spec);
        }

        this.conn = DriverManager.getConnection("jdbc:sqlite:" + sqlitePath);
        initSchema();
    }

    private void initSchema() throws SQLException {
        try (Statement st = conn.createStatement()) {
            st.execute("PRAGMA busy_timeout = 5000");
            st.execute("CREATE TABLE IF NOT EXISTS sensor_node_buffer ("
                    + "id INTEGER PRIMARY KEY AUTOINCREMENT, "
                    + "device_id TEXT NOT NULL, "
                    + "zone_id INTEGER NOT NULL, "
                    + "payload TEXT NOT NULL, "
                    + "recorded_at INTEGER NOT NULL, "
                    + "is_collected INTEGER DEFAULT 0)");
            st.execute("CREATE INDEX IF NOT EXISTS idx_sensor_buffer_pending "
                    + "ON sensor_node_buffer(device_id, is_collected, id)");
        }
    }

    /**
     * Danh sách 12 trạm cảm biến chuẩn phân bố trên 3 vùng canh tác (Đà Lạt, Đồng Nai, Sơn La),
     * khớp tọa độ thực địa đã đăng ký trên danh mục hạ tầng.
     */
    public static List<SensorStationSpec> buildDefaultFieldStations() {
        return List.of(
                // Zone 1: Đà Lạt (Lâm Đồng)
                new SensorStationSpec("DEV-Z1-001", 1L, 1L, 11.938600, 108.465000),
                new SensorStationSpec("DEV-Z1-002", 1L, 1L, 11.939100, 108.465800),
                new SensorStationSpec("DEV-Z1-003", 1L, 1L, 11.939600, 108.466600),
                new SensorStationSpec("DEV-Z1-004", 1L, 1L, 11.940100, 108.467400),

                // Zone 2: Đồng Nai (Đông Nam Bộ)
                new SensorStationSpec("DEV-Z2-001", 1L, 2L, 10.933400, 107.232300),
                new SensorStationSpec("DEV-Z2-002", 1L, 2L, 10.934800, 107.232300),
                new SensorStationSpec("DEV-Z2-003", 1L, 2L, 10.936200, 107.232300),
                new SensorStationSpec("DEV-Z2-004", 1L, 2L, 10.937600, 107.232300),

                // Zone 3: Mộc Châu (Sơn La)
                new SensorStationSpec("DEV-Z3-001", 1L, 3L, 20.830000, 104.644100),
                new SensorStationSpec("DEV-Z3-002", 1L, 3L, 20.829300, 104.644400),
                new SensorStationSpec("DEV-Z3-003", 1L, 3L, 20.828600, 104.644700),
                new SensorStationSpec("DEV-Z3-004", 1L, 3L, 20.827900, 104.645000)
        );
    }

    /** Khởi chạy bộ thu phát RF tầm ngắn và chu kỳ tự đo đạc độc lập của các cảm biến. */
    public void start(boolean verboseConsole) throws IOException {
        radioServer = HttpServer.create(new InetSocketAddress("127.0.0.1", radioPort), 0);
        radioServer.createContext("/radio/v1/health", this::handleHealth);
        radioServer.createContext("/radio/v1/discover", this::handleDiscover);
        radioServer.createContext("/radio/v1/pull", this::handlePull);
        radioServer.createContext("/radio/v1/ack", this::handleAck);
        radioServer.setExecutor(Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "SensorRadio-Worker");
            t.setDaemon(true);
            return t;
        }));
        radioServer.start();

        // Chạy 1 chu kỳ lấy mẫu ban đầu để mỗi cảm biến có sẵn dữ liệu thực trong bộ nhớ Flash
        sampleAllStationsOnce(verboseConsole);

        samplerExecutor = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "FieldSensor-Sampler");
            t.setDaemon(true);
            return t;
        });
        samplerExecutor.scheduleAtFixedRate(
                () -> sampleAllStationsOnce(verboseConsole),
                sampleIntervalSeconds,
                sampleIntervalSeconds,
                TimeUnit.SECONDS
        );
    }

    public int getBoundRadioPort() {
        return radioServer != null ? radioServer.getAddress().getPort() : radioPort;
    }

    /** Thực hiện 1 chu kỳ đo cho 1 trạm cảm biến và ghi vào SQLite cục bộ của cảm biến. */
    private synchronized boolean sampleStationOnce(SensorStationSpec spec, long epochSeconds) {
        try {
            // Giữ tối đa 30 bản ghi chưa thu thập trên mỗi nút cảm biến (cơ chế Ring Buffer bộ nhớ Flash)
            trimOldestUncollectedIfExceeds(spec.deviceId, 29);

            SensorData reading = anomalyProbability > 0.0
                    ? SensorData.generateWithAnomalyOption(spec.farmId, spec.zoneId, spec.deviceId, anomalyProbability)
                    : SensorData.generateRandom(spec.farmId, spec.zoneId, spec.deviceId);
            reading.setTimestamp(epochSeconds);

            saveBufferedReading(spec.deviceId, spec.zoneId, reading);
            totalSampledRecords++;
            return true;
        } catch (SQLException e) {
            System.err.println("[SENSOR-NODE] Loi ghi Flash SQLite tai " + spec.deviceId + ": " + e.getMessage());
            return false;
        }
    }

    /** Thực hiện 1 chu kỳ đo cho toàn bộ trạm cảm biến và ghi vào SQLite cục bộ của cảm biến. */
    public synchronized int sampleAllStationsOnce(boolean logOutput) {
        int count = 0;
        long baseEpoch = System.currentTimeMillis() / 1000L;
        for (SensorStationSpec spec : stations) {
            if (sampleStationOnce(spec, baseEpoch)) {
                count++;
            }
        }
        if (logOutput) {
            try {
                System.out.printf("[FIELD-SENSORS] Da do & luu Flash cuc bo %d tram | Tong ban ghi cho UAV thu thap: %d%n",
                        count, countAllPending());
            } catch (SQLException ignored) {
            }
        }
        return count;
    }

    public synchronized void saveBufferedReading(String deviceId, long zoneId, SensorData data) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement(
                "INSERT INTO sensor_node_buffer(device_id, zone_id, payload, recorded_at, is_collected) VALUES (?, ?, ?, ?, 0)")) {
            ps.setString(1, deviceId.toUpperCase());
            ps.setLong(2, zoneId);
            ps.setString(3, data.toCompactJson());
            ps.setLong(4, data.getTimestamp());
            ps.executeUpdate();
        }
    }

    private void trimOldestUncollectedIfExceeds(String deviceId, int maxKeep) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement(
                "DELETE FROM sensor_node_buffer WHERE id IN ("
                        + "SELECT id FROM sensor_node_buffer WHERE device_id = ? AND is_collected = 0 "
                        + "ORDER BY id DESC LIMIT -1 OFFSET ?)")) {
            ps.setString(1, deviceId.toUpperCase());
            ps.setInt(2, maxKeep);
            ps.executeUpdate();
        }
    }

    public synchronized int countPendingForDevice(String deviceId) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement(
                "SELECT COUNT(*) FROM sensor_node_buffer WHERE device_id = ? AND is_collected = 0")) {
            ps.setString(1, deviceId.toUpperCase());
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? rs.getInt(1) : 0;
            }
        }
    }

    public synchronized int countAllPending() throws SQLException {
        try (Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery("SELECT COUNT(*) FROM sensor_node_buffer WHERE is_collected = 0")) {
            return rs.next() ? rs.getInt(1) : 0;
        }
    }

    public synchronized int countAllCollected() throws SQLException {
        try (Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery("SELECT COUNT(*) FROM sensor_node_buffer WHERE is_collected = 1")) {
            return rs.next() ? rs.getInt(1) : 0;
        }
    }

    public synchronized BufferedSensorRecord peekNewestPendingRecord(String deviceId) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement(
                "SELECT id, device_id, zone_id, payload FROM sensor_node_buffer "
                        + "WHERE device_id = ? AND is_collected = 0 ORDER BY id DESC LIMIT 1")) {
            ps.setString(1, deviceId.toUpperCase());
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    SensorData sd = GSON.fromJson(rs.getString("payload"), SensorData.class);
                    return new BufferedSensorRecord(
                            rs.getLong("id"),
                            rs.getString("device_id"),
                            rs.getLong("zone_id"),
                            sd
                    );
                }
            }
        }
        return null;
    }

    public synchronized List<Long> peekAllPendingRecordIds(String deviceId) throws SQLException {
        List<Long> ids = new ArrayList<>();
        try (PreparedStatement ps = conn.prepareStatement(
                "SELECT id FROM sensor_node_buffer WHERE device_id = ? AND is_collected = 0 ORDER BY id ASC")) {
            ps.setString(1, deviceId.toUpperCase());
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    ids.add(rs.getLong("id"));
                }
            }
        }
        return ids;
    }

    public synchronized List<BufferedSensorRecord> peekPendingRecords(String deviceId, int limit) throws SQLException {
        List<BufferedSensorRecord> list = new ArrayList<>();
        try (PreparedStatement ps = conn.prepareStatement(
                "SELECT id, device_id, zone_id, payload FROM sensor_node_buffer "
                        + "WHERE device_id = ? AND is_collected = 0 ORDER BY id ASC LIMIT ?")) {
            ps.setString(1, deviceId.toUpperCase());
            ps.setInt(2, Math.max(1, limit));
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    SensorData sd = GSON.fromJson(rs.getString("payload"), SensorData.class);
                    list.add(new BufferedSensorRecord(
                            rs.getLong("id"),
                            rs.getString("device_id"),
                            rs.getLong("zone_id"),
                            sd
                    ));
                }
            }
        }
        return list;
    }

    public synchronized int acknowledgeCollected(String deviceId, Collection<Long> recordIds) throws SQLException {
        if (recordIds == null || recordIds.isEmpty()) {
            return 0;
        }
        int updated = 0;
        try (PreparedStatement ps = conn.prepareStatement(
                "UPDATE sensor_node_buffer SET is_collected = 1 WHERE id = ? AND device_id = ? AND is_collected = 0")) {
            String normalizedDev = deviceId.toUpperCase();
            for (Long id : recordIds) {
                if (id == null) continue;
                ps.setLong(1, id);
                ps.setString(2, normalizedDev);
                updated += ps.executeUpdate();
            }
        }
        return updated;
    }

    public synchronized void clearAll() throws SQLException {
        try (Statement st = conn.createStatement()) {
            st.execute("DELETE FROM sensor_node_buffer");
        }
    }

    // ==================== LOCAL SHORT-RANGE RF RADIO HANDLERS ====================

    private void handleHealth(HttpExchange exchange) throws IOException {
        if (!"GET".equalsIgnoreCase(exchange.getRequestMethod())) {
            sendJson(exchange, 405, "{\"error\":\"Method Not Allowed\"}");
            return;
        }
        try {
            JsonObject resp = new JsonObject();
            resp.addProperty("status", "RADIO_MESH_ONLINE");
            resp.addProperty("stationCount", stations.size());
            resp.addProperty("totalPendingRecords", countAllPending());
            resp.addProperty("totalCollectedRecords", countAllCollected());
            resp.addProperty("totalSampledRecords", totalSampledRecords);
            sendJson(exchange, 200, GSON.toJson(resp));
        } catch (SQLException e) {
            sendJson(exchange, 500, "{\"error\":\"SQLite error\"}");
        }
    }

    private void handleDiscover(HttpExchange exchange) throws IOException {
        if (!"GET".equalsIgnoreCase(exchange.getRequestMethod())) {
            sendJson(exchange, 405, "{\"error\":\"Method Not Allowed\"}");
            return;
        }
        Map<String, String> query = parseQueryParams(exchange.getRequestURI());
        double uavLat = parseDouble(query.get("lat"), Double.NaN);
        double uavLng = parseDouble(query.get("lng"), Double.NaN);
        double radiusM = parseDouble(query.get("radiusM"), DEFAULT_RF_RANGE_METERS);
        long zoneFilter = (long) parseDouble(query.get("zoneId"), -1);
        boolean includeFresh = Boolean.parseBoolean(query.getOrDefault("includeFresh", "false"));

        if (Double.isNaN(uavLat) || Double.isNaN(uavLng)) {
            sendJson(exchange, 400, "{\"error\":\"Missing UAV coordinates (lat, lng)\"}");
            return;
        }

        try {
            JsonArray reachable = new JsonArray();
            long nowEpoch = System.currentTimeMillis() / 1000L;
            for (SensorStationSpec spec : stations) {
                if (zoneFilter > 0 && spec.zoneId != zoneFilter) {
                    continue;
                }
                double distM = WaypointMissionValidator.haversineDistanceMeters(
                        uavLat, uavLng, spec.latitude, spec.longitude);
                if (distM <= radiusM) {
                    int pending = countPendingForDevice(spec.deviceId);
                    if (pending == 0 && includeFresh) {
                        sampleStationOnce(spec, nowEpoch);
                        pending = countPendingForDevice(spec.deviceId);
                    }
                    if (pending > 0) {
                        JsonObject beacon = new JsonObject();
                        beacon.addProperty("deviceId", spec.deviceId);
                        beacon.addProperty("zoneId", spec.zoneId);
                        beacon.addProperty("latitude", spec.latitude);
                        beacon.addProperty("longitude", spec.longitude);
                        beacon.addProperty("distanceMeters", Math.round(distM * 10.0) / 10.0);
                        beacon.addProperty("pendingRecords", pending);
                        reachable.add(beacon);
                    }
                }
            }
            JsonObject root = new JsonObject();
            root.add("beacons", reachable);
            sendJson(exchange, 200, GSON.toJson(root));
        } catch (SQLException e) {
            sendJson(exchange, 500, "{\"error\":\"SQLite error\"}");
        }
    }

    private void handlePull(HttpExchange exchange) throws IOException {
        if (!"POST".equalsIgnoreCase(exchange.getRequestMethod())) {
            sendJson(exchange, 405, "{\"error\":\"Method Not Allowed\"}");
            return;
        }
        JsonObject req = readJsonBody(exchange);
        if (req == null || !req.has("deviceId") || !req.has("uavLat") || !req.has("uavLng")) {
            sendJson(exchange, 400, "{\"error\":\"Missing deviceId, uavLat or uavLng\"}");
            return;
        }

        String deviceId = req.get("deviceId").getAsString().trim().toUpperCase();
        String uavId = req.has("uavId") ? req.get("uavId").getAsString() : "UAV-UNKNOWN";
        double uavLat = req.get("uavLat").getAsDouble();
        double uavLng = req.get("uavLng").getAsDouble();
        double maxRangeM = req.has("radiusM") ? req.get("radiusM").getAsDouble() : DEFAULT_RF_RANGE_METERS;
        int limit = req.has("limit") ? req.get("limit").getAsInt() : 50;
        boolean latestOnly = req.has("latestOnly") && !req.get("latestOnly").isJsonNull() && req.get("latestOnly").getAsBoolean();

        SensorStationSpec station = stationMap.get(deviceId);
        if (station == null) {
            sendJson(exchange, 404, "{\"error\":\"UNKNOWN_SENSOR_NODE\"}");
            return;
        }

        // Kiểm tra vật lý khoảng cách sóng vô tuyến ngay tại nút cảm biến
        double distM = WaypointMissionValidator.haversineDistanceMeters(
                uavLat, uavLng, station.latitude, station.longitude);
        if (distM > maxRangeM) {
            JsonObject err = new JsonObject();
            err.addProperty("error", "OUT_OF_RF_RANGE");
            err.addProperty("distanceMeters", Math.round(distM * 10.0) / 10.0);
            err.addProperty("maxRangeMeters", maxRangeM);
            sendJson(exchange, 403, GSON.toJson(err));
            return;
        }

        try {
            List<BufferedSensorRecord> returnedRecords;
            List<Long> idsToAck;
            if (latestOnly) {
                long nowEpoch = System.currentTimeMillis() / 1000L;
                BufferedSensorRecord newest = peekNewestPendingRecord(deviceId);
                long staleThresholdSec = Math.max(5L, sampleIntervalSeconds * 2L);
                if (newest == null || Math.abs(nowEpoch - newest.data.getTimestamp()) > staleThresholdSec) {
                    sampleStationOnce(station, nowEpoch);
                    newest = peekNewestPendingRecord(deviceId);
                }
                returnedRecords = (newest != null) ? List.of(newest) : List.of();
                idsToAck = peekAllPendingRecordIds(deviceId);
            } else {
                List<BufferedSensorRecord> allPending = peekPendingRecords(deviceId, limit);
                returnedRecords = allPending;
                idsToAck = new ArrayList<>();
                for (BufferedSensorRecord rec : returnedRecords) {
                    idsToAck.add(rec.recordId);
                }
            }

            JsonArray arr = new JsonArray();
            for (BufferedSensorRecord rec : returnedRecords) {
                JsonObject item = new JsonObject();
                item.addProperty("recordId", rec.recordId);
                item.add("data", GSON.toJsonTree(rec.data));
                arr.add(item);
            }
            JsonArray ackIds = new JsonArray();
            for (Long ackId : idsToAck) {
                ackIds.add(ackId);
            }
            JsonObject resp = new JsonObject();
            resp.addProperty("deviceId", deviceId);
            resp.addProperty("uavId", uavId);
            resp.addProperty("distanceMeters", Math.round(distM * 10.0) / 10.0);
            resp.addProperty("count", returnedRecords.size());
            resp.add("records", arr);
            resp.add("ackRecordIds", ackIds);
            sendJson(exchange, 200, GSON.toJson(resp));
        } catch (SQLException e) {
            sendJson(exchange, 500, "{\"error\":\"SQLite error\"}");
        }
    }

    private void handleAck(HttpExchange exchange) throws IOException {
        if (!"POST".equalsIgnoreCase(exchange.getRequestMethod())) {
            sendJson(exchange, 405, "{\"error\":\"Method Not Allowed\"}");
            return;
        }
        JsonObject req = readJsonBody(exchange);
        if (req == null || !req.has("deviceId") || !req.has("recordIds") || !req.get("recordIds").isJsonArray()) {
            sendJson(exchange, 400, "{\"error\":\"Missing deviceId or recordIds\"}");
            return;
        }
        String deviceId = req.get("deviceId").getAsString().trim().toUpperCase();
        String uavId = req.has("uavId") ? req.get("uavId").getAsString() : "UAV";
        List<Long> ids = new ArrayList<>();
        for (var el : req.getAsJsonArray("recordIds")) {
            ids.add(el.getAsLong());
        }

        try {
            int acked = acknowledgeCollected(deviceId, ids);
            System.out.printf("   [RF-NODE %s] Da ban giao & nhan ACK %d ban ghi cho %s%n", deviceId, acked, uavId);
            JsonObject resp = new JsonObject();
            resp.addProperty("deviceId", deviceId);
            resp.addProperty("acknowledged", acked);
            sendJson(exchange, 200, GSON.toJson(resp));
        } catch (SQLException e) {
            sendJson(exchange, 500, "{\"error\":\"SQLite error\"}");
        }
    }

    private static JsonObject readJsonBody(HttpExchange exchange) throws IOException {
        try (InputStream is = exchange.getRequestBody()) {
            String body = new String(is.readAllBytes(), StandardCharsets.UTF_8);
            return GSON.fromJson(body, JsonObject.class);
        } catch (Exception e) {
            return null;
        }
    }

    private static void sendJson(HttpExchange exchange, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=UTF-8");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = exchange.getResponseBody()) {
            os.write(bytes);
        }
    }

    private static Map<String, String> parseQueryParams(URI uri) {
        Map<String, String> map = new HashMap<>();
        if (uri == null || uri.getRawQuery() == null) return map;
        for (String pair : uri.getRawQuery().split("&")) {
            int idx = pair.indexOf('=');
            if (idx > 0) {
                map.put(pair.substring(0, idx), pair.substring(idx + 1));
            }
        }
        return map;
    }

    private static double parseDouble(String val, double fallback) {
        if (val == null || val.isBlank()) return fallback;
        try {
            return Double.parseDouble(val);
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    @Override
    public void close() {
        if (samplerExecutor != null) {
            samplerExecutor.shutdownNow();
        }
        if (radioServer != null) {
            radioServer.stop(0);
        }
        try {
            if (conn != null && !conn.isClosed()) {
                conn.close();
            }
        } catch (SQLException ignored) {
        }
    }
}
