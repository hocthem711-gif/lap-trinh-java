package com.iot.simulator;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Kiểm thử tích hợp toàn luồng vật lý tách biệt:
 *   [Field Sensor Node (SQLite Flash + RF)] --(Haversine <= 95m: Pull & ACK)--> [UAV Onboard SQLite] --(Pure MQTT)--> [Broker]
 */
class FieldSensorToUavPipelineTest {

    static class CapturingMqttPublisher extends MqttPublisher {
        boolean connected = true;
        final List<String> topics = new ArrayList<>();
        final List<String> payloads = new ArrayList<>();

        CapturingMqttPublisher() {
            super("tcp://mock-broker:1883", "uav-test-client", 1);
        }

        @Override
        public boolean isConnected() {
            return connected;
        }

        @Override
        public synchronized void publish(String topic, String payload) {
            if (!connected) {
                throw new RuntimeException("MQTT Broker offline");
            }
            topics.add(topic);
            payloads.add(payload);
        }

        @Override
        public double publishWithLatency(String topic, String payload) {
            publish(topic, payload);
            return 1.2;
        }
    }

    @Test
    @DisplayName("RF-01: Nút cảm biến tự đo lưu SQLite riêng và từ chối UAV nằm ngoài bán kính sóng RF (> 95m)")
    void testFieldSensorSamplesLocallyAndEnforcesRfRange(@TempDir Path tempDir) throws Exception {
        String sensorDb = tempDir.resolve("field_sensors.db").toString();
        List<FieldSensorNodeCluster.SensorStationSpec> singleStation = List.of(
                new FieldSensorNodeCluster.SensorStationSpec("DEV-Z1-001", 1L, 1L, 11.938600, 108.465000)
        );

        try (FieldSensorNodeCluster cluster = new FieldSensorNodeCluster(sensorDb, 0, 60, singleStation)) {
            cluster.start(false);
            int port = cluster.getBoundRadioPort();
            UavRadioClient radioClient = new UavRadioClient(port);

            assertTrue(radioClient.isRadioMeshAlive());
            assertEquals(1, cluster.countPendingForDevice("DEV-Z1-001"));

            // 1. UAV đứng cách trạm cảm biến ~600m (> 95m): không quét thấy beacon & bị từ chối kéo dữ liệu
            double farLat = 11.944000;
            double farLng = 108.465000;
            assertTrue(radioClient.discoverReachableBeacons(farLat, farLng, 95.0, 1L).isEmpty(),
                    "UAV ngoài vùng phủ sóng không được thu thấy beacon của cảm biến");
            assertNull(radioClient.pullSensorRecords("UAV-ALPHA-01", "DEV-Z1-001", farLat, farLng, 95.0, 10),
                    "Cảm biến phải từ chối yêu cầu Pull khi UAV ở ngoài bán kính RF");
            assertEquals(1, cluster.countPendingForDevice("DEV-Z1-001"),
                    "Dữ liệu trên cảm biến phải giữ nguyên khi UAV ở quá xa");

            // 2. UAV bay vào cách trạm ~35m (<= 95m): thu được đúng gói dữ liệu cảm biến đã đo trước đó
            double nearLat = 11.938900;
            double nearLng = 108.465100;
            List<UavRadioClient.NearbyBeacon> beacons = radioClient.discoverReachableBeacons(nearLat, nearLng, 95.0, 1L);
            assertEquals(1, beacons.size());
            assertEquals("DEV-Z1-001", beacons.get(0).deviceId());

            UavRadioClient.PulledBatch pulled = radioClient.pullSensorRecords(
                    "UAV-ALPHA-01", "DEV-Z1-001", nearLat, nearLng, 95.0, 10);
            assertNotNull(pulled);
            assertEquals(1, pulled.readings().size());
            assertEquals("DEV-Z1-001", pulled.readings().get(0).getDeviceId());
        }
    }

    @Test
    @DisplayName("RF-02: Giao thức 2 pha (Pull -> Store -> ACK) bảo toàn dữ liệu trên cảm biến nếu đứt sóng RF trước khi ACK")
    void testTwoPhaseRfPullAndAckPreventsDataLossOnRadioDrop(@TempDir Path tempDir) throws Exception {
        String sensorDb = tempDir.resolve("rf_ack_test.db").toString();
        List<FieldSensorNodeCluster.SensorStationSpec> singleStation = List.of(
                new FieldSensorNodeCluster.SensorStationSpec("DEV-Z1-001", 1L, 1L, 11.938600, 108.465000)
        );

        try (FieldSensorNodeCluster cluster = new FieldSensorNodeCluster(sensorDb, 0, 60, singleStation)) {
            cluster.start(false);
            cluster.sampleAllStationsOnce(false); // Tổng cộng 2 bản ghi đang chờ trên DEV-Z1-001
            assertEquals(2, cluster.countPendingForDevice("DEV-Z1-001"));

            UavRadioClient radioClient = new UavRadioClient(cluster.getBoundRadioPort());

            // Lần 1: UAV kéo 2 bản ghi nhưng đứt kết nối trước khi gửi ACK
            UavRadioClient.PulledBatch firstAttempt = radioClient.pullSensorRecords(
                    "UAV-ALPHA-01", "DEV-Z1-001", 11.938700, 108.465100, 95.0, 10);
            assertNotNull(firstAttempt);
            assertEquals(2, firstAttempt.readings().size());
            assertEquals(2, cluster.countPendingForDevice("DEV-Z1-001"),
                    "Chưa nhận ACK thì nút cảm biến tuyệt đối không được xóa dữ liệu khỏi bộ đệm");

            // Lần 2: UAV nhận lại và gửi ACK xác nhận -> nút cảm biến mới đánh dấu hoàn tất bàn giao
            assertTrue(radioClient.acknowledgeRecords("UAV-ALPHA-01", "DEV-Z1-001", firstAttempt.recordIds()));
            assertEquals(0, cluster.countPendingForDevice("DEV-Z1-001"));
            assertEquals(2, cluster.countAllCollected());
        }
    }

    @Test
    @DisplayName("RF-03: Toàn luồng UAV bay thực tế rút toàn bộ 4 trạm cảm biến Zone 1 qua RF và bắn thuần MQTT lên Broker")
    void testEndToEndSensorToUavFlightToMqttBrokerRelay(@TempDir Path tempDir) throws Exception {
        String sensorDb = tempDir.resolve("e2e_sensors.db").toString();
        List<FieldSensorNodeCluster.SensorStationSpec> z1Stations = FieldSensorNodeCluster.buildDefaultFieldStations()
                .stream()
                .filter(s -> s.zoneId == 1L)
                .toList();

        try (FieldSensorNodeCluster cluster = new FieldSensorNodeCluster(sensorDb, 0, 120, z1Stations)) {
            cluster.start(false);
            // Tích lũy thêm 1 chu kỳ đo -> mỗi trạm có đúng 2 bản ghi thực (4 trạm x 2 = 8 bản ghi)
            cluster.sampleAllStationsOnce(false);
            assertEquals(8, cluster.countAllPending());

            UavRadioClient radioClient = new UavRadioClient(cluster.getBoundRadioPort());
            CapturingMqttPublisher broker = new CapturingMqttPublisher();
            List<WaypointMissionValidator.WaypointItem> route = UavFlightSimulator.buildZoneWaypoints("UAV-ALPHA-01");

            String uavDb = tempDir.resolve("uav_onboard.db").toString();
            try (OfflineStorageManager uavStorage = new OfflineStorageManager(uavDb)) {
                UavOfflineSyncManager syncMgr = new UavOfflineSyncManager("UAV-ALPHA-01", "UAV-TOKEN-ALPHA-01", uavStorage);
                UavFlightSimulator flightSim = new UavFlightSimulator("UAV-ALPHA-01", "Mission-DaLat-E2E", route);

                flightSim.simulateFlight(broker, UavFlightSimulator.TELEMETRY_TOPIC, true, telem -> {
                    for (UavRadioClient.NearbyBeacon beacon : radioClient.discoverReachableBeacons(
                            telem.latitude, telem.longitude, 95.0, 1L)) {
                        UavRadioClient.PulledBatch batch = radioClient.pullSensorRecords(
                                "UAV-ALPHA-01", beacon.deviceId(), telem.latitude, telem.longitude, 95.0, 50);
                        if (batch != null && !batch.readings().isEmpty()) {
                            try {
                                for (SensorData sd : batch.readings()) {
                                    uavStorage.save(sd);
                                }
                                radioClient.acknowledgeRecords("UAV-ALPHA-01", batch.deviceId(), batch.recordIds());
                                syncMgr.sync(broker, 10);
                                broker.publish(UavFlightSimulator.COLLECTION_EVENT_TOPIC,
                                        "{\"eventType\":\"UAV_SENSOR_COLLECTED\",\"uavId\":\"UAV-ALPHA-01\",\"sensorCode\":\""
                                                + batch.deviceId() + "\",\"zoneId\":1}");
                            } catch (Exception e) {
                                fail("Lỗi đồng bộ RF -> MQTT: " + e.getMessage());
                            }
                        }
                    }
                });

                // Xác minh cả 4 trạm cảm biến Zone 1 đã được UAV bay qua rút sạch 8 bản ghi
                assertEquals(0, cluster.countAllPending(), "Toàn bộ 4 trạm cảm biến Đà Lạt phải được UAV thu thập hết");
                assertEquals(8, cluster.countAllCollected());
                assertEquals(0, uavStorage.countPending(), "UAV phải đẩy hết dữ liệu Onboard lên MQTT Broker");
                assertEquals(8, uavStorage.countSynced());
            }

            // Xác minh các gói MQTT được bắn lên Broker đúng giao thức
            assertTrue(broker.topics.contains(UavFlightSimulator.TELEMETRY_TOPIC), "Phải có gói Telemetry UAV qua MQTT");
            assertTrue(broker.topics.contains(UavOfflineSyncManager.TOPIC_HANDSHAKE), "Phải có gói Handshake F18 qua MQTT");
            assertTrue(broker.topics.contains(UavOfflineSyncManager.TOPIC_BULK), "Phải có gói Bulk Sync cảm biến qua MQTT");
            assertTrue(broker.topics.contains(UavFlightSimulator.COLLECTION_EVENT_TOPIC), "Phải có gói sự kiện UAV_SENSOR_COLLECTED qua MQTT");

            // Xác minh gói Handshake mang đúng Token xác thực F18 của UAV-ALPHA-01
            boolean hasAuthenticatedHandshake = false;
            for (int i = 0; i < broker.topics.size(); i++) {
                if (UavOfflineSyncManager.TOPIC_HANDSHAKE.equals(broker.topics.get(i))
                        && broker.payloads.get(i).contains("UAV-TOKEN-ALPHA-01")) {
                    hasAuthenticatedHandshake = true;
                    break;
                }
            }
            assertTrue(hasAuthenticatedHandshake, "Handshake MQTT của UAV bắt buộc phải kèm Token F18 hợp lệ");
        }
    }

    @Test
    @DisplayName("RF-04: Bay thu thập ở cả 3 khu vực mỗi chuyến thu đúng 4 gói tin gần nhất (đủ 5 chỉ số, không có waterLevel)")
    void testAllThreeZonesCollectExactlyFourLatestFiveMetricPacketsPerFlight(@TempDir Path tempDir) throws Exception {
        String sensorDb = tempDir.resolve("all_zones_sensors.db").toString();
        List<FieldSensorNodeCluster.SensorStationSpec> allStations = FieldSensorNodeCluster.buildDefaultFieldStations();
        Gson gson = new Gson();

        try (FieldSensorNodeCluster cluster = new FieldSensorNodeCluster(sensorDb, 0, 120, allStations)) {
            cluster.start(false);
            cluster.sampleAllStationsOnce(false); // 2 bản ghi/trạm -> UAV chỉ kéo đúng 1 bản ghi gần nhất mỗi trạm

            UavRadioClient radioClient = new UavRadioClient(cluster.getBoundRadioPort());

            record ZoneFlightSpec(String uavCode, long zoneId) {}
            List<ZoneFlightSpec> flights = List.of(
                    new ZoneFlightSpec("UAV-ALPHA-01", 1L),
                    new ZoneFlightSpec("UAV-BETA-02", 2L),
                    new ZoneFlightSpec("UAV-GAMMA-03", 3L)
            );

            for (ZoneFlightSpec spec : flights) {
                CapturingMqttPublisher broker = new CapturingMqttPublisher();
                List<WaypointMissionValidator.WaypointItem> route = UavFlightSimulator.buildZoneWaypoints(spec.uavCode());
                String token = UavOfflineSyncManager.resolveDefaultToken(spec.uavCode());
                Path onboardDb = Path.of("uav_onboard_" + spec.uavCode().toLowerCase() + ".db");
                Files.deleteIfExists(onboardDb);
                try {
                    IoTSimulatorApp.executeFlightWithRfCollectionAndMqttRelay(
                            spec.uavCode(), token, "Mission-Test-Z" + spec.zoneId(),
                            spec.zoneId(), route, true, radioClient, broker);
                } finally {
                    Files.deleteIfExists(onboardDb);
                }

                List<JsonObject> bulkRecords = new ArrayList<>();
                for (int i = 0; i < broker.topics.size(); i++) {
                    if (UavOfflineSyncManager.TOPIC_BULK.equals(broker.topics.get(i))) {
                        JsonObject bulk = gson.fromJson(broker.payloads.get(i), JsonObject.class);
                        JsonArray recs = bulk.getAsJsonArray("records");
                        for (JsonElement el : recs) {
                            bulkRecords.add(el.getAsJsonObject());
                        }
                    }
                }

                assertEquals(4, bulkRecords.size(),
                        "Chuyến bay " + spec.uavCode() + " tại Zone " + spec.zoneId() + " phải thu đúng 4 gói tin từ 4 cảm biến");

                Set<String> deviceIds = new HashSet<>();
                for (JsonObject rec : bulkRecords) {
                    String devId = rec.get("deviceId").getAsString();
                    deviceIds.add(devId);
                    assertEquals(spec.zoneId(), rec.get("zoneId").getAsLong());
                    assertTrue(rec.has("temperature") && !rec.get("temperature").isJsonNull());
                    assertTrue(rec.has("humidity") && !rec.get("humidity").isJsonNull());
                    assertTrue(rec.has("soilMoisture") && !rec.get("soilMoisture").isJsonNull());
                    assertTrue(rec.has("light") && !rec.get("light").isJsonNull());
                    assertTrue(rec.has("ph") && !rec.get("ph").isJsonNull());
                    assertFalse(rec.has("waterLevel"), "Gói tin không được chứa trường waterLevel");
                }
                assertEquals(4, deviceIds.size(), "Phải thu đủ 4 trạm cảm biến khác nhau trong Zone " + spec.zoneId());
            }
        }
    }

    @Test
    @DisplayName("RF-05: Bay đồng thời cả 3 UAV tại 3 khu vực cùng lúc qua ExecutorService không xung đột dữ liệu")
    void testConcurrentThreeUavFlightsAcrossAllThreeZones(@TempDir Path tempDir) throws Exception {
        String sensorDb = tempDir.resolve("concurrent_3uav_sensors.db").toString();
        List<FieldSensorNodeCluster.SensorStationSpec> allStations = FieldSensorNodeCluster.buildDefaultFieldStations();
        Gson gson = new Gson();

        try (FieldSensorNodeCluster cluster = new FieldSensorNodeCluster(sensorDb, 0, 120, allStations)) {
            cluster.start(false);
            UavRadioClient radioClient = new UavRadioClient(cluster.getBoundRadioPort());
            CapturingMqttPublisher sharedBroker = new CapturingMqttPublisher();

            record ZoneFlightSpec(String uavCode, long zoneId) {}
            List<ZoneFlightSpec> flights = List.of(
                    new ZoneFlightSpec("UAV-ALPHA-01", 1L),
                    new ZoneFlightSpec("UAV-BETA-02", 2L),
                    new ZoneFlightSpec("UAV-GAMMA-03", 3L)
            );

            for (ZoneFlightSpec spec : flights) {
                Files.deleteIfExists(Path.of("uav_onboard_" + spec.uavCode().toLowerCase() + ".db"));
            }

            java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(3);
            java.util.concurrent.CountDownLatch startGate = new java.util.concurrent.CountDownLatch(1);
            try {
                List<java.util.concurrent.Future<Integer>> futures = new ArrayList<>();
                for (ZoneFlightSpec spec : flights) {
                    futures.add(pool.submit(() -> {
                        startGate.await();
                        List<WaypointMissionValidator.WaypointItem> route = UavFlightSimulator.buildZoneWaypoints(spec.uavCode());
                        String token = UavOfflineSyncManager.resolveDefaultToken(spec.uavCode());
                        return IoTSimulatorApp.executeFlightWithRfCollectionAndMqttRelay(
                                spec.uavCode(), token, "Mission-Concurrent-Z" + spec.zoneId(),
                                spec.zoneId(), route, true, radioClient, sharedBroker);
                    }));
                }
                startGate.countDown();
                for (java.util.concurrent.Future<Integer> future : futures) {
                    assertTrue(future.get(15, java.util.concurrent.TimeUnit.SECONDS) > 0);
                }
            } finally {
                pool.shutdownNow();
                for (ZoneFlightSpec spec : flights) {
                    Files.deleteIfExists(Path.of("uav_onboard_" + spec.uavCode().toLowerCase() + ".db"));
                }
            }

            Map<String, Set<String>> collectedStationsByUav = new HashMap<>();
            Set<String> telemetryUavs = new HashSet<>();
            for (int i = 0; i < sharedBroker.topics.size(); i++) {
                String topic = sharedBroker.topics.get(i);
                String payload = sharedBroker.payloads.get(i);
                if (UavFlightSimulator.TELEMETRY_TOPIC.equals(topic)) {
                    JsonObject telem = gson.fromJson(payload, JsonObject.class);
                    telemetryUavs.add(telem.get("uavId").getAsString());
                } else if (UavOfflineSyncManager.TOPIC_BULK.equals(topic)) {
                    JsonObject bulk = gson.fromJson(payload, JsonObject.class);
                    String uavId = bulk.get("uavId").getAsString();
                    Set<String> stations = collectedStationsByUav.computeIfAbsent(uavId, k -> new HashSet<>());
                    for (JsonElement el : bulk.getAsJsonArray("records")) {
                        stations.add(el.getAsJsonObject().get("deviceId").getAsString());
                    }
                }
            }

            assertEquals(Set.of("UAV-ALPHA-01", "UAV-BETA-02", "UAV-GAMMA-03"), telemetryUavs,
                    "Cả 3 UAV phải phát Telemetry song song");
            assertEquals(4, collectedStationsByUav.getOrDefault("UAV-ALPHA-01", Set.of()).size());
            assertEquals(4, collectedStationsByUav.getOrDefault("UAV-BETA-02", Set.of()).size());
            assertEquals(4, collectedStationsByUav.getOrDefault("UAV-GAMMA-03", Set.of()).size());
        }
    }
}
