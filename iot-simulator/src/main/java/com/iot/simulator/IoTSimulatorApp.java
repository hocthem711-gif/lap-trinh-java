package com.iot.simulator;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * Bộ điều phối trung tâm cho hệ thống IoT Sensor Nodes & UAV Data Mule Gateway:
 *   1. Field Sensor Nodes (Thực địa): gradlew run --args="--sensor-nodes [intervalSec] [radioPort]"
 *   2. UAV Standby Dock (Trực trạm):  gradlew run --args="--uav-standby [uavCode] [uavToken] [backendUrl] [brokerUrl]"
 *   3. UAV Flight LERP (LTJ-35):      gradlew run --args="--flight-sim [uavCode] [brokerUrl] [backendUrl]"
 *   4. Direct Gateway Stream (F20):   gradlew run
 *   5. Load Test (LTJ-15):            gradlew run --args="--load-test 20 1 10"
 *   6. Mission Validator (LTJ-20):    gradlew run --args="--test-mission"
 *   7. Offline Sync (LTJ-25):         gradlew run --args="--test-offline-sync 30 10"
 *   8. Extreme Alert (LTJ-30):        gradlew run --args="--test-extreme-alert"
 *   9. System Testing (LTJ-40):       gradlew run --args="--system-test [backendUrl] [brokerUrl]"
 */
public class IoTSimulatorApp {

    public static final String LOCAL_MOSQUITTO_BROKER = "tcp://localhost:1883";
    public static final String FALLBACK_PUBLIC_BROKER = "tcp://broker.hivemq.com:1883";
    private static final String TOPIC_BASE = "iot/ltj/sensor";
    private static final int DEFAULT_SENSORS = 3;
    private static final int DEFAULT_INTERVAL = 1;
    private static final int QOS = 1;
    private static final String OFFLINE_DB = "iot_offline.db";
    private static final String DEFAULT_UAV_ID = "UAV-ALPHA-01";
    private static final int SYNC_BATCH_SIZE = 10;
    private static final double SENSOR_COLLECTION_RADIUS_METERS = 75.0;
    private static final String LINE = "=".repeat(78);

    private static final String DEFAULT_DEVICE_KEY =
            System.getenv().getOrDefault("SF_DEVICE_API_KEY", "SF-IOT-GATEWAY-KEY-2026");
    private static final Map<Long, String> PENDING_COMPLETION_SYNC = new java.util.concurrent.ConcurrentHashMap<>();
    private static final java.time.format.DateTimeFormatter PACKET_DATETIME_FMT =
            java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    public static class VirtualDevice {
        public final Long farmId;
        public final Long zoneId;
        public final String zoneName;
        public final String deviceId;
        public final String topic;

        public VirtualDevice(Long farmId, Long zoneId, String zoneName, String deviceId, String topic) {
            this.farmId = farmId;
            this.zoneId = zoneId;
            this.zoneName = zoneName;
            this.deviceId = deviceId;
            this.topic = topic;
        }
    }

    /**
     * Tự động đồng bộ địa chỉ MQTT Broker với Backend:
     * 1. Nếu có tham số CLI hoặc biến môi trường MQTT_BROKER_URL -> dùng địa chỉ đó.
     * 2. Nếu Mosquitto cục bộ đang mở cổng localhost:1883 -> ưu tiên dùng tcp://localhost:1883.
     * 3. Nếu chưa bật Mosquitto cục bộ -> dùng tcp://broker.hivemq.com:1883 (khớp cùng cơ chế fallback của Backend).
     */
    public static String resolveBrokerUrl(String explicitBrokerUrl) {
        if (explicitBrokerUrl != null && !explicitBrokerUrl.isBlank()) {
            return explicitBrokerUrl.trim();
        }
        String envBroker = System.getenv("MQTT_BROKER_URL");
        if (envBroker != null && !envBroker.isBlank()) {
            return envBroker.trim();
        }
        if (isLocalMosquittoReachable()) {
            return LOCAL_MOSQUITTO_BROKER;
        }
        return FALLBACK_PUBLIC_BROKER;
    }

    private static boolean isLocalMosquittoReachable() {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress("127.0.0.1", 1883), 400);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    public static String normalizeUavCode(String rawCode) {
        if (rawCode == null || rawCode.isBlank()) {
            return DEFAULT_UAV_ID;
        }
        return switch (rawCode.trim().toUpperCase()) {
            case "UAV-001" -> "UAV-ALPHA-01";
            case "UAV-002" -> "UAV-BETA-02";
            case "UAV-003" -> "UAV-GAMMA-03";
            default -> rawCode.trim().toUpperCase();
        };
    }

    public static long resolveDefaultZoneForUav(String uavCode) {
        return switch (normalizeUavCode(uavCode)) {
            case "UAV-BETA-02" -> 2L;
            case "UAV-GAMMA-03" -> 3L;
            default -> 1L;
        };
    }

    public static void main(String[] args) {
        String mode = strArg(args, 0, "");
        switch (mode.toLowerCase()) {
            case "--sensor-nodes" ->
                    runAutonomousFieldSensorNodes(
                            intArg(args, 1, 3),
                            intArg(args, 2, FieldSensorNodeCluster.DEFAULT_RADIO_PORT),
                            strArg(args, 3, SystemTestRunner.DEFAULT_BACKEND_URL));
            case "--system-test" -> new SystemTestRunner(
                    strArg(args, 1, SystemTestRunner.DEFAULT_BACKEND_URL),
                    resolveBrokerUrl(strArg(args, 2, ""))).runFullSystemTestSuite();
            case "--uav-standby" ->
                    runUavStandbyMode(
                            strArg(args, 1, "ALL"),
                            strArg(args, 2, ""),
                            strArg(args, 3, SystemTestRunner.DEFAULT_BACKEND_URL),
                            resolveBrokerUrl(strArg(args, 4, "")));
            case "--test-uav-flight", "--flight-sim" ->
                    runUavFlightSimulation(
                            strArg(args, 1, DEFAULT_UAV_ID),
                            resolveBrokerUrl(strArg(args, 2, "")),
                            strArg(args, 3, SystemTestRunner.DEFAULT_BACKEND_URL),
                            "--test-uav-flight".equalsIgnoreCase(mode));
            case "--test-extreme-alert" ->
                    runExtremeAlertTestSuite(resolveBrokerUrl(strArg(args, 1, "")));
            case "--test-offline-sync" ->
                    runOfflineSyncTestSuite(intArg(args, 1, 30), intArg(args, 2, 10));
            case "--test-mission" ->
                    WaypointMissionValidator.runAutomatedMissionTestSuite();
            case "--load-test" ->
                    runSimulation(resolveBrokerUrl(null), intArg(args, 1, 20), intArg(args, 2, DEFAULT_INTERVAL),
                            intArg(args, 3, 10), strArg(args, 4, ""), true);
            default ->
                    runSimulation(resolveBrokerUrl(strArg(args, 0, "")), intArg(args, 1, DEFAULT_SENSORS),
                            intArg(args, 2, 3), 0, "", false);
        }
    }

    /**
     * Chế độ Cụm Nút Cảm Biến Tự Hành Ngoài Thực Địa (--sensor-nodes):
     * Các cảm biến hoạt động hoàn toàn độc lập trong tiến trình riêng:
     * - Tự lấy mẫu vi khí hậu định kỳ và lưu vào bộ nhớ Flash SQLite (sensor_nodes.db).
     * - KHÔNG kết nối MQTT Broker trung tâm, KHÔNG gửi dữ liệu HTTP lên Backend.
     * - Chỉ mở sóng vô tuyến RF tầm ngắn cục bộ chờ UAV bay vào bán kính <= 95m để kéo dữ liệu.
     */
    public static void runAutonomousFieldSensorNodes(int sampleIntervalSeconds, int radioPort, String backendApiUrl) {
        HttpClient metadataClient = (backendApiUrl == null || backendApiUrl.isBlank()) ? null
                : HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
        List<FieldSensorNodeCluster.SensorStationSpec> stations = discoverRegisteredStationsMetadata(metadataClient, backendApiUrl);

        printHeader("SMART FARM - CUM NUT CAM BIEN TU HANH NGOAI THUC DIA (RF MESH NODES)",
                String.format("So tram cam bien : %d tram (3 Khu vuc: Da Lat, Dong Nai, Son La)", stations.size()),
                String.format("Chu ky tu do     : %d giay/lan -> Luu Flash SQLite (%s)",
                        sampleIntervalSeconds, FieldSensorNodeCluster.DEFAULT_SENSOR_DB),
                String.format("Kenh song RF     : 127.0.0.1:%d (Ban kinh thu phat vat ly <= %.0fm)",
                        radioPort, SENSOR_COLLECTION_RADIUS_METERS),
                "Co che truyen    : KHONG gui thang Backend/Broker - Chi ban giao khi UAV bay qua!");

        try (FieldSensorNodeCluster cluster = new FieldSensorNodeCluster(
                FieldSensorNodeCluster.DEFAULT_SENSOR_DB, radioPort, sampleIntervalSeconds, stations)) {
            cluster.start(true);
            Runtime.getRuntime().addShutdownHook(new Thread(cluster::close));
            while (!Thread.currentThread().isInterrupted()) {
                Thread.sleep(5000);
            }
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            System.err.println("!! Loi khoi chay FieldSensorNodeCluster: " + e.getMessage());
        }
    }

    /** Khởi tạo N cảm biến ảo phân bổ đồng đều vào 3 vùng canh tác (Zone A, B, C). */
    public static List<VirtualDevice> buildVirtualDevices(int totalSensors) {
        String[] zoneNames = {"Zone 1 - Da Lat (Lam Dong)", "Zone 2 - Dong Nai (Dong Nam Bo)", "Zone 3 - Son La (Moc Chau)"};
        List<VirtualDevice> list = new ArrayList<>();
        for (int i = 0; i < totalSensors; i++) {
            long zoneId = (i % 3) + 1;
            String devId = String.format("DEV-Z%d-%03d", zoneId, (i / 3) + 1);
            String topic = String.format("%s/zone-%d/%s", TOPIC_BASE, zoneId, devId.toLowerCase());
            list.add(new VirtualDevice(1L, zoneId, zoneNames[i % 3], devId, topic));
        }
        return list;
    }

    /**
     * Chế độ kiểm thử luồng cảm biến cố định có Gateway trực tuyến & Load Test MQTT (LTJ-15 / F20).
     * Dữ liệu chỉ đi thuần qua giao thức MQTT tới Broker (không gọi tắt HTTP sang Backend).
     */
    private static void runSimulation(String brokerUrl, int totalSensors, int intervalSeconds,
                                      int durationSeconds, String optionalHttpTarget, boolean isLoadTest) {
        printHeader(isLoadTest
                        ? "SMART FARM IOT - KIEM THU TAI CAM BIEN QUA MQTT BROKER (LTJ-15)"
                        : "SMART FARM IOT - FIXED GATEWAY MQTT STREAM (PURE MQTT -> BROKER)",
                String.format("MQTT Broker : %s (QoS %d)", brokerUrl, QOS),
                String.format("So luong    : %d sensors | Chu ky: %d giay/lan", totalSensors, intervalSeconds));

        List<VirtualDevice> devices = buildVirtualDevices(totalSensors);
        MqttPublisher publisher = connectOptional(brokerUrl, "IoTSim_");

        try (OfflineStorageManager storage = new OfflineStorageManager(OFFLINE_DB)) {
            if (!isLoadTest && storage.countPending() > 100) {
                System.out.printf(">> Don dep %d ban ghi ton dong cu trong SQLite tu cac lan chay truoc...%n", storage.countPending());
                storage.clear();
            }
            UavOfflineSyncManager syncManager = new UavOfflineSyncManager(DEFAULT_UAV_ID, storage);
            ExecutorService threadPool = Executors.newFixedThreadPool(Math.min(totalSensors, 20));
            HttpClient httpClient = (optionalHttpTarget == null || optionalHttpTarget.isBlank()) ? null
                    : HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

            int totalCycles = isLoadTest ? Math.max(1, durationSeconds / Math.max(1, intervalSeconds)) : Integer.MAX_VALUE;
            int sentPackets = 0, successPackets = 0, offlinePackets = 0, anomalyCount = 0;
            double sumLatency = 0, minLatency = Double.MAX_VALUE, maxLatency = 0;
            long startTimeMs = System.currentTimeMillis();

            for (int cycle = 1; cycle <= totalCycles; cycle++) {
                long cycleStartMs = System.currentTimeMillis();
                if (!publisher.isConnected() && cycle % 5 == 0) {
                    try { publisher.connect(); } catch (Exception ignored) {}
                }
                syncManager.syncIfOnline(publisher, SYNC_BATCH_SIZE);

                List<Future<Double>> tasks = new ArrayList<>();
                for (VirtualDevice dev : devices) {
                    sentPackets++;
                    SensorData data = SensorData.generateWithAnomalyOption(dev.farmId, dev.zoneId, dev.deviceId, 0.05);
                    if ("ANOMALY".equals(data.getStatus())) anomalyCount++;
                    final int pktIdx = sentPackets;

                    tasks.add(threadPool.submit(() -> {
                        double latency = syncManager.sendOrStore(publisher, dev.topic, data);
                        if (httpClient != null && optionalHttpTarget.endsWith("/simulator")) {
                            sendToBackendHttp(httpClient, optionalHttpTarget, data.toCompactJson());
                        }
                        if (!isLoadTest) {
                            if (latency >= 0) {
                                System.out.printf("[#%04d][MQTT %.1fms] %s >> %s%n", pktIdx, latency, data, dev.topic);
                            } else {
                                System.out.printf("[#%04d][OFFLINE -> SQLite] %s%n", pktIdx, data);
                            }
                        }
                        return latency;
                    }));
                }

                for (Future<Double> task : tasks) {
                    try {
                        double lat = task.get();
                        if (lat < 0) { offlinePackets++; continue; }
                        successPackets++;
                        sumLatency += lat;
                        minLatency = Math.min(minLatency, lat);
                        maxLatency = Math.max(maxLatency, lat);
                    } catch (Exception e) {
                        System.err.println("  [Loi gui goi tin]: " + e.getMessage());
                    }
                }

                long elapsed = System.currentTimeMillis() - cycleStartMs;
                System.out.printf("  [Chu ky %02d] %s - %d sensors trong %d ms%n", cycle,
                        publisher.isConnected() ? "MQTT BROKER ONLINE" : "OFFLINE (SQLite)", totalSensors, elapsed);

                long sleepMs = (intervalSeconds * 1000L) - elapsed;
                if (cycle < totalCycles && sleepMs > 0) {
                    try { Thread.sleep(sleepMs); } catch (InterruptedException e) { Thread.currentThread().interrupt(); break; }
                }
            }

            threadPool.shutdown();
            publisher.disconnect();
            System.out.printf("  [SQLite] Con ton chua dong bo: %d ban ghi%n", storage.countPending());

            if (isLoadTest) {
                double totalSec = Math.max(1.0, (System.currentTimeMillis() - startTimeMs) / 1000.0);
                double avgLat = successPackets > 0 ? (sumLatency / successPackets) : 0.0;
                if (minLatency == Double.MAX_VALUE) minLatency = 0.0;
                printHeader("BAO CAO KET QUA LOAD TEST (LTJ-15 SUMMARY)",
                        String.format("1. So cam bien gia lap      : %d sensors (3 Zones A, B, C)", totalSensors),
                        String.format("2. Goi tin MQTT thanh cong  : %d / %d (%.1f%%) | Offline SQLite: %d",
                                successPackets, sentPackets, (successPackets * 100.0 / sentPackets), offlinePackets),
                        String.format("3. Goi tin chen nhieu (F19) : %d packets", anomalyCount),
                        String.format("4. Thong luong (Throughput) : %.2f packets/s (~%.2f chi so/s)",
                                successPackets / totalSec, (successPackets * 4.0) / totalSec),
                        String.format("5. Do tre MQTT (Min/Avg/Max): %.2f ms / %.2f ms / %.2f ms",
                                minLatency, avgLat, maxLatency));
            }
        } catch (Exception e) {
            System.err.println("!! Loi khoi tao luu tru SQLite: " + e.getMessage());
        }
    }

    public static void runOfflineSyncTestSuite(int totalRecords, int batchSize) {
        System.out.println("=== KIEM THU UAV OFFLINE SYNC QUA MQTT BROKER (LTJ-25) ===");
        String syncUavCode = DEFAULT_UAV_ID;
        String brokerUrl = resolveBrokerUrl(null);
        try (OfflineStorageManager storage = new OfflineStorageManager(OFFLINE_DB)) {
            storage.clear();
            long baseTs = java.time.Instant.now().getEpochSecond() - totalRecords * 2L;
            for (int i = 1; i <= totalRecords; i++) {
                long zoneId = ((i - 1) % 3) + 1;
                SensorData sd = SensorData.generateRandom(1L, zoneId, String.format("DEV-Z%d-001", zoneId));
                sd.setTimestamp(baseTs + i);
                storage.save(sd);
            }
            System.out.println("[OFFLINE] Da luu " + storage.countPending() + " ban ghi vao SQLite cua UAV (" + syncUavCode + ").");

            MqttPublisher publisher = connectOptional(brokerUrl, "UAV_");
            int synced = 0;
            if (publisher.isConnected()) {
                synced = new UavOfflineSyncManager(syncUavCode, storage).sync(publisher, batchSize);
                publisher.disconnect();
            } else {
                System.err.println("!! Khong ket noi duoc MQTT Broker (" + brokerUrl + "). Du lieu giu nguyen trong SQLite.");
            }

            System.out.printf("[KET QUA] Da dong bo MQTT %d/%d | Con ton: %d -> %s%n",
                    synced, totalRecords, storage.countPending(), storage.countPending() == 0 ? "PASS" : "PENDING_BROKER");
        } catch (Exception e) {
            System.err.println("!! Loi: " + e.getMessage() + " (du lieu van an toan trong SQLite)");
        }
    }

    public static void runExtremeAlertTestSuite(String brokerUrl) {
        String resolvedBroker = resolveBrokerUrl(brokerUrl);
        printHeader("SMART FARM IOT - KIEM THU BAN DATA CUC DOAN QUA MQTT & ALERT ENGINE (LTJ-30)",
                "MQTT Broker : " + resolvedBroker,
                "Muc tieu    : Ban du lieu cuc doan qua MQTT (Nhiet do 60C, Pin 5%) de Backend tu kich hoat Alert");

        MqttPublisher publisher = connectOptional(resolvedBroker, "AlertSim_");
        String[][] scenarios = {
            {"TEMP_60C", "Kich ban 1: Nhiet do cuc doan 60.0 C (> 35.0 C)", "DEV-Z1-001"},
            {"BATTERY_5PCT", "Kich ban 2: Muc pin khan cap 5.0% (<= 10.0%)", "DEV-Z2-001"},
            {"DUAL_CRITICAL", "Kich ban 3: Cuc doan kep (60.0 C, Pin 5.0%, Dat kho 25%)", "DEV-Z3-001"}
        };

        int passed = 0;
        for (int i = 0; i < scenarios.length; i++) {
            long zoneId = (i % 3) + 1;
            String devId = scenarios[i][2];
            String topic = String.format("%s/zone-%d/%s", TOPIC_BASE, zoneId, devId.toLowerCase());
            SensorData data = SensorData.generateExtremeAlertData(1L, zoneId, devId, scenarios[i][0]);
            String json = data.toCompactJson();

            System.out.printf("[%s] %s | Topic: %s%n  Payload: %s%n", scenarios[i][0], scenarios[i][1], topic, json);
            boolean sentMqtt = false;
            if (publisher.isConnected()) {
                try {
                    publisher.publish(topic, json);
                    sentMqtt = true;
                } catch (Exception e) {
                    System.err.println("  MQTT Loi: " + e.getMessage());
                }
            }
            boolean valid = data.getTemperature() >= -10.0 && data.getTemperature() <= 60.0
                    && data.getBatteryLevel() >= 0.0 && data.getBatteryLevel() <= 100.0
                    && (data.getTemperature() > 35.0 || data.getBatteryLevel() <= 10.0);
            if (valid) passed++;
            System.out.printf("  Trang thai: %s | Kenh truyen: %s%n",
                    valid ? "PASS" : "FAIL", sentMqtt ? "PURE MQTT -> BROKER" : "BROKER OFFLINE");
        }
        publisher.disconnect();
        System.out.printf("%s%n  TONG KET LTJ-30: %d / %d KICH BAN PASS%n%s%n", LINE, passed, scenarios.length, LINE);
    }

    public static void runUavFlightSimulation(String uavOrBroker, boolean isFastMode) {
        boolean looksLikeUrl = uavOrBroker != null && (uavOrBroker.startsWith("tcp://") || uavOrBroker.startsWith("ssl://"));
        runUavFlightSimulation(
                looksLikeUrl ? DEFAULT_UAV_ID : uavOrBroker,
                looksLikeUrl ? uavOrBroker : resolveBrokerUrl(null),
                SystemTestRunner.DEFAULT_BACKEND_URL,
                isFastMode);
    }

    private record PlannedRouteInfo(String title, long zoneId, List<WaypointMissionValidator.WaypointItem> waypoints) {}

    /**
     * Mô phỏng chuyến bay UAV thu thập dữ liệu cảm biến thực địa:
     *   [Field Sensor Nodes (SQLite Flash + RF)] --(RF <= 95m: Pull & ACK)--> [UAV Onboard SQLite] --(Pure MQTT)--> [MQTT Broker] --> [Backend]
     * Hỗ trợ chạy đồng thời cả 3 UAV tại 3 khu vực khi truyền targetUavId = "ALL".
     */
    public static void runUavFlightSimulation(String targetUavId, String brokerUrl, String backendApiUrl, boolean isFastMode) {
        if (targetUavId != null && "ALL".equalsIgnoreCase(targetUavId.trim())) {
            String resolvedBroker = resolveBrokerUrl(brokerUrl);
            HttpClient httpClient = (backendApiUrl == null || backendApiUrl.isBlank()) ? null
                    : HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
            String baseApi = (backendApiUrl != null && backendApiUrl.endsWith("/"))
                    ? backendApiUrl.substring(0, backendApiUrl.length() - 1) : backendApiUrl;
            UavRadioClient radioClient = new UavRadioClient(FieldSensorNodeCluster.DEFAULT_RADIO_PORT);
            FieldSensorNodeCluster embeddedCluster = ensureFieldSensorMeshActive(radioClient, httpClient, baseApi);
            MqttPublisher sharedPublisher = connectOptional(resolvedBroker, "UavFleet_");
            List<String> fleet = List.of("UAV-ALPHA-01", "UAV-BETA-02", "UAV-GAMMA-03");
            ExecutorService pool = Executors.newFixedThreadPool(fleet.size());
            try {
                List<Future<Integer>> futures = new ArrayList<>();
                for (String code : fleet) {
                    futures.add(pool.submit(() -> executeSingleSimulatedFlight(
                            code, resolvedBroker, httpClient, baseApi, radioClient, sharedPublisher, isFastMode)));
                }
                int sumFrames = 0;
                for (Future<Integer> f : futures) {
                    try { sumFrames += f.get(); } catch (Exception ignored) {}
                }
                System.out.printf("%s%n  TONG KET DOI BAY 3 UAV: %d GOI TELEMETRY QUA MQTT HOAN TAT%n%s%n",
                        LINE, sumFrames, LINE);
            } finally {
                pool.shutdownNow();
                sharedPublisher.disconnect();
                if (embeddedCluster != null) {
                    embeddedCluster.close();
                }
            }
            return;
        }

        String uavCode = normalizeUavCode(targetUavId);
        String resolvedBroker = resolveBrokerUrl(brokerUrl);
        HttpClient httpClient = (backendApiUrl == null || backendApiUrl.isBlank()) ? null
                : HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
        String baseApi = (backendApiUrl != null && backendApiUrl.endsWith("/"))
                ? backendApiUrl.substring(0, backendApiUrl.length() - 1) : backendApiUrl;
        UavRadioClient radioClient = new UavRadioClient(FieldSensorNodeCluster.DEFAULT_RADIO_PORT);
        FieldSensorNodeCluster embeddedCluster = ensureFieldSensorMeshActive(radioClient, httpClient, baseApi);
        MqttPublisher publisher = connectOptional(resolvedBroker, "UavFlight_" + uavCode + "_");

        int totalTelemetryFrames = executeSingleSimulatedFlight(
                uavCode, resolvedBroker, httpClient, baseApi, radioClient, publisher, isFastMode);

        publisher.disconnect();
        if (embeddedCluster != null) {
            embeddedCluster.close();
        }
        System.out.printf("%s%n  TONG KET CHUYEN BAY (%s): %d GOI TELEMETRY QUA MQTT HOAN TAT%n%s%n",
                LINE, uavCode, totalTelemetryFrames, LINE);
    }

    private static int executeSingleSimulatedFlight(String uavCode,
                                                      String resolvedBroker,
                                                      HttpClient httpClient,
                                                      String baseApi,
                                                      UavRadioClient radioClient,
                                                      MqttPublisher publisher,
                                                      boolean isFastMode) {
        String uavToken = UavOfflineSyncManager.resolveDefaultToken(uavCode);
        String missionName = "Mission-Live-" + uavCode + "-" + System.currentTimeMillis();
        long defaultZoneId = resolveDefaultZoneForUav(uavCode);
        PlannedRouteInfo dynamicPlan = (httpClient != null && baseApi != null && !baseApi.isBlank())
                ? fetchLatestPlannedRoute(httpClient, baseApi, uavCode, defaultZoneId)
                : null;

        List<WaypointMissionValidator.WaypointItem> route = (dynamicPlan != null)
                ? dynamicPlan.waypoints()
                : UavFlightSimulator.buildZoneWaypoints(uavCode);
        long zoneId = (dynamicPlan != null) ? dynamicPlan.zoneId() : defaultZoneId;
        String routeSource = (dynamicPlan != null)
                ? ("Dong bo tu Ke hoach Web (" + toConsoleAscii(dynamicPlan.title()) + ")")
                : "Lo trinh khao sat Khu vuc " + zoneId;

        printHeader("SMART FARM UAV - BAY THU THAP RF TU CAM BIEN & BAN MQTT LEN BROKER (LTJ-35)",
                "Ma UAV         : " + uavCode + " (" + route.size() + " chang bay - " + routeSource + ")",
                "Kenh RF Sensor : 127.0.0.1:" + FieldSensorNodeCluster.DEFAULT_RADIO_PORT,
                "MQTT Broker    : " + resolvedBroker + " (Kenh truyen Telemetry & Sensor DUY NHAT)",
                "Che do bay     : " + (isFastMode ? "TEST NHANH (Fast Mode)" : "REALTIME (1 giay/buoc)"));

        // Khởi tạo bản ghi Mission trên hệ thống quản lý chuyến bay trước khi cất cánh (Control Plane)
        if (httpClient != null && baseApi != null && !baseApi.isBlank()) {
            StringBuilder wpJson = new StringBuilder();
            for (int i = 0; i < route.size(); i++) {
                WaypointMissionValidator.WaypointItem w = route.get(i);
                if (i > 0) wpJson.append(",");
                wpJson.append(String.format(Locale.US,
                        "{\"order\":%d,\"latitude\":%.6f,\"longitude\":%.6f,\"altitude\":%.1f,\"speed\":%.1f,\"type\":\"%s\"}",
                        w.order, w.latitude, w.longitude, w.altitude, w.speed, w.type));
            }
            String createMissionJson = String.format(Locale.US,
                    "{\"missionName\":\"%s\",\"uavId\":\"%s\",\"zoneId\":%d,\"waypoints\":[%s]}",
                    missionName, uavCode, zoneId, wpJson);
            sendToBackendHttp(httpClient, baseApi + "/missions", createMissionJson);
        }

        return executeFlightWithRfCollectionAndMqttRelay(
                uavCode, uavToken, missionName, zoneId, route, isFastMode, radioClient, publisher);
    }

    /**
     * Chế độ Trực trạm UAV thực tế (--uav-standby):
     * - Nhận lệnh xuất kích từ Web Dashboard cho tối đa toàn đội bay (3 UAV ở 3 khu vực) đồng thời.
     * - Mỗi UAV bay trên luồng thực thi riêng (ExecutorService), không chặn vòng lặp kiểm tra lệnh của các UAV khác.
     * - Khi bay: chỉ thu thập dữ liệu thật từ Cụm Cảm Biến Thực Địa qua sóng RF tầm ngắn (<= 95m),
     *   lưu vào bộ nhớ Onboard SQLite của UAV, và đẩy toàn bộ Telemetry + Sensor Data qua MQTT Broker.
     */
    public static void runUavStandbyMode(String targetUavCode, String uavToken, String backendApiUrl, String brokerUrl) {
        boolean watchAllFleet = targetUavCode == null
                || targetUavCode.isBlank()
                || "ALL".equalsIgnoreCase(targetUavCode.trim());
        List<String> watchedUavs = watchAllFleet
                ? List.of("UAV-ALPHA-01", "UAV-BETA-02", "UAV-GAMMA-03")
                : List.of(normalizeUavCode(targetUavCode));
        String resolvedBroker = resolveBrokerUrl(brokerUrl);
        String baseApi = (backendApiUrl != null && backendApiUrl.endsWith("/"))
                ? backendApiUrl.substring(0, backendApiUrl.length() - 1)
                : (backendApiUrl != null && !backendApiUrl.isBlank() ? backendApiUrl : SystemTestRunner.DEFAULT_BACKEND_URL);

        HttpClient httpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();
        Gson gson = new Gson();
        String clientTag = watchAllFleet ? "FLEET" : watchedUavs.get(0);
        MqttPublisher publisher = connectOptional(resolvedBroker, "UavStandby_" + clientTag + "_");
        UavRadioClient radioClient = new UavRadioClient(FieldSensorNodeCluster.DEFAULT_RADIO_PORT);
        FieldSensorNodeCluster embeddedCluster = ensureFieldSensorMeshActive(radioClient, httpClient, baseApi);
        java.io.BufferedReader consoleReader = new java.io.BufferedReader(
                new java.io.InputStreamReader(System.in, java.nio.charset.StandardCharsets.UTF_8));
        Map<String, Long> announcedPendingMissionByUav = new HashMap<>();
        Map<String, Long> lastHeartbeatSentAtMs = new HashMap<>();
        Map<String, Future<?>> activeFlights = new java.util.concurrent.ConcurrentHashMap<>();
        ExecutorService flightExecutor = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "UavFlightWorker");
            t.setDaemon(true);
            return t;
        });

        printHeader("SMART FARM UAV - TRAM TRUC CHIEN & THU THAP CAM BIEN THUC DIA QUA RF -> MQTT",
                "Doi bay truc   : " + String.join(", ", watchedUavs) + " (Ho tro bay dong thoi da khu vuc)",
                "Kenh RF Sensor : 127.0.0.1:" + FieldSensorNodeCluster.DEFAULT_RADIO_PORT
                        + (embeddedCluster == null ? " (Tien trinh --sensor-nodes doc lap)" : " (Daemon FieldSensorNodeCluster doc lap)"),
                "MQTT Broker    : " + resolvedBroker + " (Telemetry & Sensor Relay)",
                "Trang thai     : Dang truc tram, cho lenh DISPATCH / DUYET BAY tu Web Dashboard...");

        try {
            while (!Thread.currentThread().isInterrupted()) {
                try {
                    if (!publisher.isConnected()) {
                        try { publisher.connect(); } catch (Exception ignored) {}
                    }

                    if (!PENDING_COMPLETION_SYNC.isEmpty()) {
                        for (Map.Entry<Long, String> entry : new ArrayList<>(PENDING_COMPLETION_SYNC.entrySet())) {
                            long doneId = entry.getKey();
                            int telemCode = sendHttpWithStatus(httpClient, "POST", baseApi + "/missions/" + doneId + "/telemetry", entry.getValue());
                            int stCode = sendHttpWithStatus(httpClient, "PATCH", baseApi + "/missions/" + doneId + "/status", "{\"status\":\"COMPLETED\"}");
                            boolean telemSettled = telemCode >= 200 && telemCode < 500;
                            boolean stSettled = stCode >= 200 && stCode < 500;
                            if (telemSettled && stSettled) {
                                PENDING_COMPLETION_SYNC.remove(doneId);
                                if (stCode >= 200 && stCode < 300) {
                                    System.out.printf(">> [SELF-HEAL] Da dong bo trang thai COMPLETED cho nhiem vu #%d sau khi Backend khoi dong lai.%n", doneId);
                                }
                            }
                        }
                    }

                    for (String uavCode : watchedUavs) {
                        try {
                            Future<?> runningFlight = activeFlights.get(uavCode);
                            if (runningFlight != null) {
                                if (!runningFlight.isDone()) {
                                    // UAV này đang bay ở luồng riêng -> không chặn vòng lặp, tiếp tục kiểm tra các UAV khu vực khác
                                    continue;
                                }
                                activeFlights.remove(uavCode, runningFlight);
                            }

                            String effectiveToken = (!watchAllFleet && uavToken != null && !uavToken.isBlank())
                                    ? uavToken.trim()
                                    : UavOfflineSyncManager.resolveDefaultToken(uavCode);

                            // 1. Gửi Heartbeat định kỳ (mỗi 25s) từ UAV lên hệ thống qua MQTT (hoặc REST Dock nếu mất Broker)
                            long nowMs = System.currentTimeMillis();
                            long lastHbMs = lastHeartbeatSentAtMs.getOrDefault(uavCode, 0L);
                            if (nowMs - lastHbMs >= 25_000L) {
                                String hsJson = String.format(
                                        "{\"action\":\"HEARTBEAT\",\"code\":\"%s\",\"uavId\":\"%s\",\"token\":\"%s\",\"pendingRecords\":0,\"requestTime\":%d}",
                                        uavCode, uavCode, effectiveToken, nowMs / 1000L);
                                boolean dockAuthed = false;
                                if (publisher.isConnected()) {
                                    try {
                                        publisher.publish(UavOfflineSyncManager.TOPIC_HANDSHAKE, hsJson);
                                        dockAuthed = true;
                                    } catch (Exception ignored) {
                                    }
                                }
                                if (!dockAuthed) {
                                    dockAuthed = sendToBackendHttpOk(httpClient, baseApi + "/uavs/handshake",
                                            String.format("{\"action\":\"HEARTBEAT\",\"code\":\"%s\",\"token\":\"%s\"}", uavCode, effectiveToken));
                                }
                                if (dockAuthed) {
                                    lastHeartbeatSentAtMs.put(uavCode, nowMs);
                                }
                            }

                            // 2. Kiểm tra hàng đợi lệnh xuất kích tại trạm sạc (Control Plane)
                            HttpRequest pendingReq = HttpRequest.newBuilder()
                                    .uri(URI.create(baseApi + "/missions/pending/" + uavCode))
                                    .timeout(Duration.ofSeconds(8))
                                    .header("X-Device-Key", DEFAULT_DEVICE_KEY)
                                    .GET()
                                    .build();
                            HttpResponse<String> resp = httpClient.send(pendingReq, HttpResponse.BodyHandlers.ofString());

                            if (resp.statusCode() != 200 || resp.body() == null || resp.body().isBlank()) {
                                continue;
                            }
                            JsonObject root = gson.fromJson(resp.body(), JsonObject.class);
                            if (root == null || !root.has("data") || !root.get("data").isJsonObject()) {
                                announcedPendingMissionByUav.remove(uavCode);
                                continue;
                            }

                            JsonObject m = root.getAsJsonObject("data");
                            long missionId = m.has("id") && !m.get("id").isJsonNull() ? m.get("id").getAsLong() : -1L;
                            if (missionId > 0 && PENDING_COMPLETION_SYNC.containsKey(missionId)) {
                                continue;
                            }
                            String mName = m.has("name") && !m.get("name").isJsonNull() ? m.get("name").getAsString() : ("Mission-" + uavCode);
                            long zoneId = m.has("zoneId") && !m.get("zoneId").isJsonNull()
                                    ? m.get("zoneId").getAsLong() : resolveDefaultZoneForUav(uavCode);
                            List<WaypointMissionValidator.WaypointItem> route = parseWaypointsFromJson(m);
                            boolean fieldConfirmed = m.has("fieldConfirmed")
                                    && !m.get("fieldConfirmed").isJsonNull()
                                    && m.get("fieldConfirmed").getAsBoolean();

                            if (route.size() < 2) {
                                continue;
                            }

                            double minAlt = route.stream().mapToDouble(w -> w.altitude).min().orElse(20.0);
                            double maxAlt = route.stream().mapToDouble(w -> w.altitude).max().orElse(20.0);

                            if (fieldConfirmed) {
                                announcedPendingMissionByUav.remove(uavCode);
                                System.out.printf("%n%s%n", LINE);
                                System.out.printf("  [LENH XUAT KICH DUOC DUYET] UAV: %s | Nhiem vu: %s (#%d) | Zone: %d | %d Waypoints | Cao do: %.0f-%.0fm%n",
                                        uavCode, toConsoleAscii(mName), missionId, zoneId, route.size(), minAlt, maxAlt);
                                System.out.println("  [FIELD-CONFIRMED] Nguoi truc hien truong da xac nhan an toan -> Cat canh song song ngay!");
                                Future<?> launched = flightExecutor.submit(() -> {
                                    try {
                                        executeFlightWithRfCollectionAndMqttRelay(
                                                missionId, uavCode, effectiveToken, mName, zoneId, route, false, radioClient, publisher, httpClient, baseApi);
                                        System.out.printf(">> [HA CANH] Da hoan thanh nhiem vu '%s' (%s). Quay lai trang thai truc tram.%n%n",
                                                toConsoleAscii(mName), uavCode);
                                    } catch (Exception flightEx) {
                                        System.err.printf("!! [LOI CHUYEN BAY] %s (#%d): %s%n", uavCode, missionId, flightEx.getMessage());
                                    }
                                });
                                activeFlights.put(uavCode, launched);
                            } else {
                                Long prevAnnounced = announcedPendingMissionByUav.get(uavCode);
                                if (prevAnnounced == null || prevAnnounced != missionId) {
                                    announcedPendingMissionByUav.put(uavCode, missionId);
                                    System.out.printf("%n%s%n", LINE);
                                    System.out.printf("  [LENH XUAT KICH MOI - CHO DUYET] UAV: %s | Nhiem vu: %s (#%d) | Zone: %d | %d Waypoints | Cao do: %.0f-%.0fm%n",
                                            uavCode, toConsoleAscii(mName), missionId, zoneId, route.size(), minAlt, maxAlt);
                                    System.out.println("  >> Dang cho Ky thuat vien Nhan lenh & Duyet bay tren Web Dashboard (hoac go Y / N:ly_do tai terminal)...");
                                }

                                // Đọc không chặn (non-blocking) từ console để không bao giờ treo vòng lặp chờ duyệt từ Web UI
                                if (System.in.available() > 0) {
                                    String line = consoleReader.readLine();
                                    String answer = line != null ? line.trim() : "";
                                    if ("Y".equalsIgnoreCase(answer) || "YES".equalsIgnoreCase(answer)) {
                                        announcedPendingMissionByUav.remove(uavCode);
                                        System.out.println("  [PRE-FLIGHT OK] Xac nhan an toan tu terminal -> Khoi dong dong co & Cat canh song song!");
                                        Future<?> launched = flightExecutor.submit(() -> {
                                            try {
                                                executeFlightWithRfCollectionAndMqttRelay(
                                                        missionId, uavCode, effectiveToken, mName, zoneId, route, false, radioClient, publisher, httpClient, baseApi);
                                                System.out.printf(">> [HA CANH] Da hoan thanh nhiem vu '%s' (%s). Quay lai trang thai truc tram.%n%n",
                                                        toConsoleAscii(mName), uavCode);
                                            } catch (Exception flightEx) {
                                                System.err.printf("!! [LOI CHUYEN BAY] %s (#%d): %s%n", uavCode, missionId, flightEx.getMessage());
                                            }
                                        });
                                        activeFlights.put(uavCode, launched);
                                    } else if (answer.toUpperCase().startsWith("N")) {
                                        announcedPendingMissionByUav.remove(uavCode);
                                        String customReason = answer.length() > 1 ? answer.substring(1).replaceFirst("^[:\\-\\s]+", "").trim() : "";
                                        String finalReason = customReason.isEmpty()
                                                ? "Nguoi truc tram tu choi cat canh sau khi kiem tra hien truong"
                                                : customReason;
                                        System.out.println("  [PRE-FLIGHT ABORT] Tam hoan chuyen bay -> Bao cao ly do ve may chu!");
                                        if (missionId > 0) {
                                            String abortJson = gson.toJson(java.util.Map.of(
                                                    "reason", finalReason,
                                                    "operatorName", "Tram dieu hanh " + uavCode
                                            ));
                                            boolean abortedOk = sendToBackendHttpOk(httpClient, baseApi + "/missions/" + missionId + "/abort", abortJson);
                                            if (!abortedOk) {
                                                sendPatchStatusHttp(httpClient, baseApi + "/missions/" + missionId + "/status", "{\"status\":\"ABORTED\"}");
                                            }
                                        }
                                    }
                                }
                            }
                        } catch (InterruptedException ie) {
                            throw ie;
                        } catch (Exception uavEx) {
                            System.out.println("[STANDBY][" + uavCode + "] Loi giao tiep Control Plane: " + uavEx.getMessage());
                        }
                    }
                    Thread.sleep(3000);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    break;
                } catch (Exception ex) {
                    System.out.println("[STANDBY] Loi giao tiep Control Plane: " + ex.getMessage());
                    try {
                        Thread.sleep(3000);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
            }
        } finally {
            flightExecutor.shutdownNow();
            publisher.disconnect();
            if (embeddedCluster != null) {
                embeddedCluster.close();
            }
        }
    }

    /**
     * Thực thi hành trình bay UAV với luồng dữ liệu thực 100%:
     * 1. UavFlightSimulator phát gói Telemetry trực tiếp lên MQTT Broker (iot/ltj/uav/telemetry).
     * 2. Ở mỗi tọa độ bay, UavRadioClient quét sóng RF tầm ngắn (<= 95m) tới Cụm Cảm Biến Thực Địa.
     * 3. Kéo toàn bộ các bản ghi cảm biến đã đo & tích lũy, ghi vào SQLite Onboard của UAV, rồi gửi ACK cho cảm biến.
     * 4. Đẩy lô dữ liệu từ SQLite Onboard của UAV lên MQTT Broker (iot/ltj/sync/* + iot/ltj/uav/collected).
     */
    static int executeFlightWithRfCollectionAndMqttRelay(String uavCode,
                                                         String uavToken,
                                                         String missionName,
                                                         long zoneId,
                                                         List<WaypointMissionValidator.WaypointItem> route,
                                                         boolean isFastMode,
                                                         UavRadioClient radioClient,
                                                         MqttPublisher publisher) {
        return executeFlightWithRfCollectionAndMqttRelay(
                -1L, uavCode, uavToken, missionName, zoneId, route, isFastMode, radioClient, publisher, null, null);
    }

    static int executeFlightWithRfCollectionAndMqttRelay(long missionId,
                                                         String uavCode,
                                                         String uavToken,
                                                         String missionName,
                                                         long zoneId,
                                                         List<WaypointMissionValidator.WaypointItem> route,
                                                         boolean isFastMode,
                                                         UavRadioClient radioClient,
                                                         MqttPublisher publisher,
                                                         HttpClient httpClient,
                                                         String baseApi) {
        if (missionId > 0) {
            PENDING_COMPLETION_SYNC.remove(missionId);
        }
        String onboardDbPath = "uav_onboard_" + uavCode.toLowerCase().replaceAll("[^a-z0-9_-]", "_") + ".db";
        UavFlightSimulator sim = new UavFlightSimulator(missionId > 0 ? missionId : null, uavCode, missionName, route);
        int[] frameCounter = {0};
        int[] totalPulledRecords = {0};
        String[] lastSyncedMissionStatus = {""};
        boolean[] aggregatedOnReturn = {false};
        Set<String> visitedStationsInFlight = new LinkedHashSet<>();
        List<SensorData> pendingHttpConfirmPackets = new ArrayList<>();

        try (OfflineStorageManager onboardStorage = new OfflineStorageManager(onboardDbPath)) {
            UavOfflineSyncManager syncManager = new UavOfflineSyncManager(uavCode, uavToken, onboardStorage);

            // Xả các bản ghi tồn đọng từ chuyến bay offline trước (nếu có) để chuyến bay mới đồng bộ sạch đúng gói tin mới
            if (publisher != null && publisher.isConnected() && onboardStorage.countPending() > 0) {
                syncManager.syncIfOnline(publisher, SYNC_BATCH_SIZE);
            }

            if (httpClient != null && baseApi != null && missionId > 0) {
                sendPatchStatusHttp(httpClient, baseApi + "/missions/" + missionId + "/status", "{\"status\":\"FLYING\"}");
                lastSyncedMissionStatus[0] = "FLYING";
            }

            sim.simulateFlight(publisher != null && publisher.isConnected() ? publisher : null,
                    UavFlightSimulator.TELEMETRY_TOPIC, isFastMode, telem -> {
                        frameCounter[0]++;
                        if (publisher != null && !publisher.isConnected() && frameCounter[0] % 5 == 0) {
                            try { publisher.connect(); } catch (Exception ignored) {}
                        }
                        boolean mqttConnected = publisher != null && publisher.isConnected();

                        boolean enteringReturnOrDone = "RETURNING".equalsIgnoreCase(telem.flightStatus)
                                || "COMPLETED".equalsIgnoreCase(telem.flightStatus);

                        // Phát telemetry trạng thái FLYING trước khi thu gói tin ở Frame đầu tiên để UI chuyển sang FLYING trước khi nhận UAV_SENSOR_COLLECTED
                        if (!enteringReturnOrDone && httpClient != null && baseApi != null) {
                            if (missionId > 0 && !"FLYING".equals(lastSyncedMissionStatus[0])) {
                                int patchCode = sendHttpWithStatus(httpClient, "PATCH", baseApi + "/missions/" + missionId + "/status",
                                        "{\"status\":\"FLYING\"}");
                                if (patchCode >= 200 && patchCode < 300) {
                                    lastSyncedMissionStatus[0] = "FLYING";
                                }
                            }
                            if (!mqttConnected || frameCounter[0] == 1) {
                                String telemUrl = missionId > 0
                                        ? (baseApi + "/missions/" + missionId + "/telemetry")
                                        : (baseApi + "/uavs/telemetry");
                                sendHttpWithStatus(httpClient, "POST", telemUrl, telem.toCompactJson());
                            }
                        }

                        // 1. Thu nhận gói tin cảm biến trong bán kính phủ sóng RF và đóng dấu năm-tháng-ngày giờ:phút:giây ngay lúc nhận
                        if (!"COMPLETED".equalsIgnoreCase(telem.flightStatus) && radioClient != null) {
                            int pulledNow = pullAndRelayFromNearbyFieldSensors(
                                    missionId, uavCode, telem, zoneId, radioClient, onboardStorage, publisher,
                                    visitedStationsInFlight, pendingHttpConfirmPackets);
                            totalPulledRecords[0] += pulledNow;
                        }

                        // 2. Ngay khi máy bay chuyển sang trạng thái BAY VỀ (RETURNING) -> tổng hợp và đồng bộ toàn bộ gói tin ngay lập tức
                        if (enteringReturnOrDone) {
                            try {
                                if (mqttConnected && onboardStorage.countPending() > 0) {
                                    System.out.println(">> [UAV RETURNING -> TONG HOP & DONG BO] Dong bo toan bo goi tin da thu ngay khi bay ve:");
                                    syncManager.syncIfOnline(publisher, SYNC_BATCH_SIZE);
                                }
                                if (httpClient != null && baseApi != null && !pendingHttpConfirmPackets.isEmpty()) {
                                    String syncSessionId = "SYNC-" + uavCode + "-" + java.time.Instant.now().getEpochSecond();
                                    Map<String, Object> bulkBody = new LinkedHashMap<>();
                                    bulkBody.put("syncSessionId", syncSessionId);
                                    bulkBody.put("uavId", uavCode);
                                    bulkBody.put("totalRecords", pendingHttpConfirmPackets.size());
                                    bulkBody.put("records", pendingHttpConfirmPackets);
                                    int bulkCode = sendHttpWithStatus(httpClient, "POST", baseApi + "/sensor-data/sync/bulk",
                                            new Gson().toJson(bulkBody));
                                    if (bulkCode >= 200 && bulkCode < 300) {
                                        pendingHttpConfirmPackets.clear();
                                    }
                                }
                                aggregatedOnReturn[0] = true;
                            } catch (Exception syncEx) {
                                System.err.println("   !! Loi dong bo khi chuyen sang RETURNING: " + syncEx.getMessage());
                            }

                            if (httpClient != null && baseApi != null) {
                                if (missionId > 0) {
                                    String targetMissionStatus = "COMPLETED".equalsIgnoreCase(telem.flightStatus)
                                            ? "COMPLETED"
                                            : "RETURNING";
                                    if (!targetMissionStatus.equals(lastSyncedMissionStatus[0])) {
                                        int patchCode = sendHttpWithStatus(httpClient, "PATCH", baseApi + "/missions/" + missionId + "/status",
                                                "{\"status\":\"" + targetMissionStatus + "\"}");
                                        if (patchCode >= 200 && patchCode < 300) {
                                            lastSyncedMissionStatus[0] = targetMissionStatus;
                                        } else if ("COMPLETED".equals(targetMissionStatus) && (patchCode < 0 || patchCode >= 500)) {
                                            PENDING_COMPLETION_SYNC.put(missionId, telem.toCompactJson());
                                        }
                                    }
                                }
                                String telemUrl = missionId > 0
                                        ? (baseApi + "/missions/" + missionId + "/telemetry")
                                        : (baseApi + "/uavs/telemetry");
                                int telemCode = sendHttpWithStatus(httpClient, "POST", telemUrl, telem.toCompactJson());
                                if ((telemCode < 0 || telemCode >= 500) && missionId > 0 && "COMPLETED".equalsIgnoreCase(telem.flightStatus)) {
                                    PENDING_COMPLETION_SYNC.put(missionId, telem.toCompactJson());
                                }
                            }
                        }
                        String mqttState = mqttConnected
                                ? "MQTT -> " + UavFlightSimulator.TELEMETRY_TOPIC
                                : (httpClient != null ? "HTTP FALLBACK -> /uavs/telemetry" : "BROKER OFFLINE (Buffering Onboard SQLite)");
                        System.out.printf("[#%03d][UAV-TELEM] %s >> %s%n", frameCounter[0], telem, mqttState);
                    });

            // Đảm bảo không còn bản ghi nào sót lại trong Onboard SQLite sau khi kết thúc hành trình
            if (publisher != null && publisher.isConnected() && onboardStorage.countPending() > 0) {
                if (!aggregatedOnReturn[0]) {
                    System.out.println(">> [UAV -> MQTT BULK SYNC] Dong bo toan bo du lieu thu thap trong chuyen bay len Broker:");
                }
                syncManager.syncIfOnline(publisher, SYNC_BATCH_SIZE);
            }

            System.out.printf("   [UAV-SUMMARY] Da thu thap qua RF %d tram (%s) | Tong %d ban ghi cam bien | Con ton Onboard SQLite: %d%n",
                    visitedStationsInFlight.size(),
                    visitedStationsInFlight.isEmpty() ? "khong co" : String.join(", ", visitedStationsInFlight),
                    totalPulledRecords[0],
                    onboardStorage.countPending());
        } catch (Exception e) {
            System.err.println("!! Loi luu tru Onboard SQLite cua UAV: " + e.getMessage());
        }
        return frameCounter[0];
    }

    private static int pullAndRelayFromNearbyFieldSensors(long missionId,
                                                          String uavCode,
                                                          UavFlightSimulator.TelemetryData telem,
                                                          long zoneId,
                                                          UavRadioClient radioClient,
                                                          OfflineStorageManager onboardStorage,
                                                          MqttPublisher publisher,
                                                          Set<String> visitedStations,
                                                          List<SensorData> pendingHttpConfirmPackets) {
        List<UavRadioClient.NearbyBeacon> beacons = radioClient.discoverReachableBeacons(
                telem.latitude, telem.longitude, SENSOR_COLLECTION_RADIUS_METERS, zoneId, true);
        if (beacons.isEmpty()) {
            return 0;
        }

        int pulledCount = 0;
        for (UavRadioClient.NearbyBeacon beacon : beacons) {
            if (visitedStations.contains(beacon.deviceId())) {
                continue;
            }
            UavRadioClient.PulledBatch batch = radioClient.pullLatestSensorRecord(
                    uavCode, beacon.deviceId(), telem.latitude, telem.longitude, SENSOR_COLLECTION_RADIUS_METERS);
            if (batch == null || batch.readings().isEmpty()) {
                continue;
            }

            try {
                // Pha 1: Đóng dấu đúng năm-tháng-ngày giờ:phút:giây tại thời điểm UAV nhận gói tin và lưu vào SQLite Onboard
                SensorData latest = batch.readings().get(batch.readings().size() - 1);
                long receivedEpochSec = java.time.Instant.now().getEpochSecond();
                latest.setTimestamp(receivedEpochSec);
                String receivedAtStr = java.time.LocalDateTime.ofInstant(
                        java.time.Instant.ofEpochSecond(receivedEpochSec),
                        java.time.ZoneId.systemDefault()
                ).format(PACKET_DATETIME_FMT);

                onboardStorage.save(latest);
                if (pendingHttpConfirmPackets != null) {
                    pendingHttpConfirmPackets.add(latest);
                }

                // Pha 2: Bắn gói ACK qua sóng RF để nút cảm biến đánh dấu đã bàn giao thành công
                radioClient.acknowledgeRecords(uavCode, batch.deviceId(), batch.recordIds());

                visitedStations.add(batch.deviceId());
                pulledCount += 1;
                System.out.printf("   +-- [RF-PULL %s | %.1fm <- %s] Thu 1 goi tin (5 chi so): %s%n",
                        receivedAtStr, batch.distanceMeters(), batch.deviceId(), latest);

                // Pha 3: Phát sự kiện thu thập kèm đầy đủ 5 chỉ số + mốc giờ nhận gói tin (YYYY-MM-DD HH:mm:ss) qua MQTT
                if (publisher != null && publisher.isConnected()) {
                    Map<String, Object> collectEvent = new LinkedHashMap<>();
                    collectEvent.put("eventType", "UAV_SENSOR_COLLECTED");
                    if (missionId > 0) {
                        collectEvent.put("missionId", missionId);
                    }
                    collectEvent.put("uavId", uavCode);
                    collectEvent.put("sensorCode", batch.deviceId());
                    collectEvent.put("zoneId", beacon.zoneId());
                    collectEvent.put("collectedCount", 1);
                    collectEvent.put("distanceMeters", Math.round(batch.distanceMeters() * 10.0) / 10.0);
                    collectEvent.put("receivedAt", receivedAtStr);
                    collectEvent.put("recordedAt", receivedAtStr);
                    collectEvent.put("timestamp", receivedEpochSec);
                    collectEvent.put("temperature", latest.getTemperature());
                    collectEvent.put("humidity", latest.getHumidity());
                    collectEvent.put("soilMoisture", latest.getSoilMoisture());
                    collectEvent.put("light", latest.getLight());
                    collectEvent.put("ph", latest.getPh());
                    collectEvent.put("batteryLevel", latest.getBatteryLevel());
                    collectEvent.put("status", latest.getStatus());
                    collectEvent.put("sensorLat", beacon.latitude());
                    collectEvent.put("sensorLng", beacon.longitude());
                    publisher.publish(UavFlightSimulator.COLLECTION_EVENT_TOPIC, new Gson().toJson(collectEvent));
                } else {
                    System.out.printf("   +-- [UAV OFFLINE] Da giu an toan goi tin (%s) cua %s trong SQLite Onboard%n",
                            receivedAtStr, batch.deviceId());
                }
            } catch (Exception ex) {
                System.err.println("   !! Loi xu ly goi du lieu RF tu " + beacon.deviceId() + ": " + ex.getMessage());
            }
        }
        return pulledCount;
    }

    private static FieldSensorNodeCluster ensureFieldSensorMeshActive(UavRadioClient radioClient,
                                                                      HttpClient httpClient,
                                                                      String baseApi) {
        if (radioClient.isRadioMeshAlive()) {
            return null;
        }
        try {
            List<FieldSensorNodeCluster.SensorStationSpec> stations = discoverRegisteredStationsMetadata(httpClient, baseApi);
            FieldSensorNodeCluster cluster = new FieldSensorNodeCluster(
                    FieldSensorNodeCluster.DEFAULT_SENSOR_DB,
                    FieldSensorNodeCluster.DEFAULT_RADIO_PORT,
                    3,
                    stations
            );
            cluster.start(false);
            return cluster;
        } catch (Exception e) {
            System.err.println(">> Canh bao: Khong the khoi chay daemon FieldSensorNodeCluster: " + e.getMessage());
            return null;
        }
    }

    /**
     * Đọc danh bạ tọa độ GPS của các trạm cảm biến đã đăng ký (chỉ đọc cấu hình Metadata lúc khởi tạo,
     * tuyệt đối không gửi dữ liệu đo qua HTTP). Nếu Backend chưa chạy, dùng danh bạ 12 trạm chuẩn 3 miền.
     */
    private static List<FieldSensorNodeCluster.SensorStationSpec> discoverRegisteredStationsMetadata(
            HttpClient httpClient, String baseApi) {
        if (httpClient == null || baseApi == null || baseApi.isBlank()) {
            return FieldSensorNodeCluster.buildDefaultFieldStations();
        }
        String cleanApi = baseApi.endsWith("/") ? baseApi.substring(0, baseApi.length() - 1) : baseApi;
        List<FieldSensorNodeCluster.SensorStationSpec> discovered = new ArrayList<>();
        Set<String> seenBaseIds = new HashSet<>();

        for (long zoneId = 1; zoneId <= 3; zoneId++) {
            try {
                HttpRequest req = HttpRequest.newBuilder()
                        .uri(URI.create(cleanApi + "/sensors/zone/" + zoneId))
                        .timeout(Duration.ofSeconds(2))
                        .header("X-Device-Key", DEFAULT_DEVICE_KEY)
                        .GET()
                        .build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                if (resp.statusCode() != 200 || resp.body() == null || resp.body().isBlank()) {
                    continue;
                }
                JsonObject root = new Gson().fromJson(resp.body(), JsonObject.class);
                if (root == null || !root.has("data") || !root.get("data").isJsonArray()) {
                    continue;
                }
                for (JsonElement el : root.getAsJsonArray("data")) {
                    if (!el.isJsonObject()) continue;
                    JsonObject s = el.getAsJsonObject();
                    if (!s.has("latitude") || s.get("latitude").isJsonNull()
                            || !s.has("longitude") || s.get("longitude").isJsonNull()) {
                        continue;
                    }
                    String code = s.has("sensorCode") && !s.get("sensorCode").isJsonNull()
                            ? s.get("sensorCode").getAsString().trim() : "";
                    if (code.isEmpty()) continue;
                    String baseId = stripMetricSuffix(code).toUpperCase();
                    if (seenBaseIds.add(baseId)) {
                        discovered.add(new FieldSensorNodeCluster.SensorStationSpec(
                                baseId, 1L, zoneId, s.get("latitude").getAsDouble(), s.get("longitude").getAsDouble()));
                    }
                }
            } catch (Exception ignored) {
            }
        }
        return discovered.isEmpty() ? FieldSensorNodeCluster.buildDefaultFieldStations() : discovered;
    }

    private static List<WaypointMissionValidator.WaypointItem> parseWaypointsFromJson(JsonObject missionObj) {
        List<WaypointMissionValidator.WaypointItem> route = new ArrayList<>();
        if (missionObj == null || !missionObj.has("waypoints") || !missionObj.get("waypoints").isJsonArray()) {
            return route;
        }
        JsonArray wps = missionObj.getAsJsonArray("waypoints");
        for (int i = 0; i < wps.size(); i++) {
            JsonObject w = wps.get(i).getAsJsonObject();
            int order = w.has("orderIndex") && !w.get("orderIndex").isJsonNull() ? w.get("orderIndex").getAsInt() : (i + 1);
            double lat = w.get("latitude").getAsDouble();
            double lng = w.get("longitude").getAsDouble();
            double alt = w.has("altitude") && !w.get("altitude").isJsonNull() ? w.get("altitude").getAsDouble() : 30.0;
            double spd = w.has("speed") && !w.get("speed").isJsonNull() ? w.get("speed").getAsDouble() : 8.0;
            String type = w.has("actionType") && !w.get("actionType").isJsonNull() ? w.get("actionType").getAsString() : "NORMAL";
            WaypointMissionValidator.WaypointItem wp = new WaypointMissionValidator.WaypointItem();
            wp.order = order;
            wp.latitude = lat;
            wp.longitude = lng;
            wp.altitude = alt;
            wp.speed = spd;
            wp.type = type;
            route.add(wp);
        }
        if (route.size() >= 2) {
            WaypointMissionValidator.WaypointItem first = route.get(0);
            WaypointMissionValidator.WaypointItem last = route.get(route.size() - 1);
            double distBackM = WaypointMissionValidator.haversineDistanceMeters(
                    last.latitude, last.longitude, first.latitude, first.longitude);
            if (distBackM > 3.0) {
                WaypointMissionValidator.WaypointItem returnWp = new WaypointMissionValidator.WaypointItem();
                returnWp.order = route.size() + 1;
                returnWp.latitude = first.latitude;
                returnWp.longitude = first.longitude;
                returnWp.altitude = 20.0;
                returnWp.speed = 8.5;
                returnWp.type = "RETURN_HOME";
                route.add(returnWp);
            }
        }
        return route;
    }

    private static String stripMetricSuffix(String sensorCode) {
        for (String suffix : new String[]{"-TEMP", "-HUM", "-SOIL", "-LIGHT", "-PH"}) {
            if (sensorCode.toUpperCase().endsWith(suffix)) {
                return sensorCode.substring(0, sensorCode.length() - suffix.length());
            }
        }
        return sensorCode;
    }

    private static MqttPublisher connectOptional(String brokerUrl, String clientPrefix) {
        MqttPublisher publisher = new MqttPublisher(brokerUrl, clientPrefix + System.currentTimeMillis(), QOS);
        try {
            publisher.connect();
        } catch (Exception e) {
            System.out.println(">> Khong ket noi duoc MQTT Broker (" + brokerUrl + ") -> Chuyen sang luu tam Onboard SQLite.");
        }
        return publisher;
    }

    private static PlannedRouteInfo fetchLatestPlannedRoute(HttpClient httpClient, String baseApi, String uavCode, long fallbackZoneId) {
        try {
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(baseApi + "/missions"))
                    .timeout(Duration.ofSeconds(8))
                    .header("X-Device-Key", DEFAULT_DEVICE_KEY)
                    .GET()
                    .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            if (resp.statusCode() != 200 || resp.body() == null || resp.body().isBlank()) {
                return null;
            }
            Gson gson = new Gson();
            JsonObject root = gson.fromJson(resp.body(), JsonObject.class);
            if (root == null || !root.has("data") || !root.get("data").isJsonArray()) {
                return null;
            }
            JsonArray arr = root.getAsJsonArray("data");
            for (int i = arr.size() - 1; i >= 0; i--) {
                if (!arr.get(i).isJsonObject()) continue;
                JsonObject m = arr.get(i).getAsJsonObject();
                String name = m.has("name") && !m.get("name").isJsonNull() ? m.get("name").getAsString() : "";
                if (name.startsWith("Mission-Live-")) continue;

                String mUav = m.has("uavId") && !m.get("uavId").isJsonNull() ? m.get("uavId").getAsString() : "";
                if (mUav.isBlank() && m.has("uav") && m.get("uav").isJsonObject()) {
                    JsonObject uObj = m.getAsJsonObject("uav");
                    if (uObj.has("code") && !uObj.get("code").isJsonNull()) {
                        mUav = uObj.get("code").getAsString();
                    }
                }
                if (!uavCode.equalsIgnoreCase(normalizeUavCode(mUav))) continue;
                if (!m.has("waypoints") || !m.get("waypoints").isJsonArray()) continue;

                List<WaypointMissionValidator.WaypointItem> parsed = parseWaypointsFromJson(m);
                if (parsed.size() < 2) continue;

                long mZone = (m.has("zoneId") && !m.get("zoneId").isJsonNull()) ? m.get("zoneId").getAsLong() : fallbackZoneId;
                return new PlannedRouteInfo(name.isBlank() ? ("Lo trinh " + uavCode) : name, mZone, parsed);
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private static int sendHttpWithStatus(HttpClient httpClient, String method, String apiUrl, String jsonPayload) {
        try {
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(apiUrl))
                    .timeout(Duration.ofSeconds(8))
                    .header("Content-Type", "application/json")
                    .header("X-Device-Key", DEFAULT_DEVICE_KEY)
                    .method(method, HttpRequest.BodyPublishers.ofString(jsonPayload))
                    .build();
            HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            return resp.statusCode();
        } catch (Exception ignored) {
            return -1;
        }
    }

    private static boolean sendPatchStatusHttp(HttpClient httpClient, String apiUrl, String jsonPayload) {
        int code = sendHttpWithStatus(httpClient, "PATCH", apiUrl, jsonPayload);
        return code >= 200 && code < 300;
    }

    private static void sendToBackendHttp(HttpClient httpClient, String apiUrl, String jsonPayload) {
        sendToBackendHttpOk(httpClient, apiUrl, jsonPayload);
    }

    private static boolean sendToBackendHttpOk(HttpClient httpClient, String apiUrl, String jsonPayload) {
        int code = sendHttpWithStatus(httpClient, "POST", apiUrl, jsonPayload);
        return code >= 200 && code < 300;
    }

    private static String strArg(String[] args, int index, String fallback) {
        return (args != null && args.length > index && args[index] != null && !args[index].isEmpty())
                ? args[index] : fallback;
    }

    private static int intArg(String[] args, int index, int fallback) {
        try {
            return (args != null && args.length > index) ? Integer.parseInt(args[index]) : fallback;
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private static String toConsoleAscii(String text) {
        if (text == null || text.isEmpty()) return "";
        String normalized = java.text.Normalizer.normalize(text, java.text.Normalizer.Form.NFD);
        return normalized
                .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
                .replace('\u0111', 'd')
                .replace('\u0110', 'D');
    }

    private static void printHeader(String title, String... details) {
        System.out.println(LINE);
        System.out.println("  " + title);
        System.out.println(LINE);
        for (String d : details) System.out.println("  * " + d);
        System.out.println(LINE);
    }
}
