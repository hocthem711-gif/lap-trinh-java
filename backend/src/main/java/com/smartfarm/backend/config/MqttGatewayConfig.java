package com.smartfarm.backend.config;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.smartfarm.backend.dto.request.BulkSyncPayload;
import com.smartfarm.backend.dto.request.HandshakeRequestDTO;
import com.smartfarm.backend.dto.request.IoTSimulatorPayload;
import com.smartfarm.backend.dto.request.UavTelemetryPayload;
import com.smartfarm.backend.service.SensorDataService;
import com.smartfarm.backend.service.UavService;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.eclipse.paho.client.mqttv3.*;
import org.eclipse.paho.client.mqttv3.persist.MemoryPersistence;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;

import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Cấu hình MQTT Gateway Subscriber & Rate Limiting (LTJ-2, LTJ-12, LTJ-32).
 * Lắng nghe telemetry từ cảm biến IoT và máy bay UAV, lưu trữ vào Database.
 */
@Configuration
@RequiredArgsConstructor
@Slf4j
public class MqttGatewayConfig {

    private final ObjectMapper objectMapper;
    private final UavService uavService;
    private final SensorDataService sensorDataService;

    @Value("${mqtt.broker.url:tcp://localhost:1883}")
    private String brokerUrl;

    @Value("${mqtt.client.id:SmartFarmGatewayBackend}")
    private String clientIdPrefix;

    private static final String FALLBACK_PUBLIC_BROKER = "tcp://broker.hivemq.com:1883";

    // Rate Limiting: 3000ms / node (LTJ-12)
    private final ConcurrentHashMap<String, Long> lastMessageTimeMap = new ConcurrentHashMap<>();
    private static final long MIN_INTERVAL_MS = 3000;

    private MqttClient mqttClient;
    private volatile boolean shuttingDown = false;

    String resolveActiveBrokerUrl() {
        String envBroker = System.getenv("MQTT_BROKER_URL");
        if (envBroker != null && !envBroker.isBlank()) {
            return envBroker.trim();
        }
        String configured = (brokerUrl != null && !brokerUrl.isBlank()) ? brokerUrl.trim() : "tcp://localhost:1883";
        if (configured.contains("localhost:1883") || configured.contains("127.0.0.1:1883")) {
            if (isLocalBrokerReachable("127.0.0.1", 1883)) {
                return configured;
            }
            log.info("[MQTT GATEWAY] Mosquitto cục bộ (localhost:1883) chưa bật -> Tự động đồng bộ sang Broker chung: {}",
                    FALLBACK_PUBLIC_BROKER);
            return FALLBACK_PUBLIC_BROKER;
        }
        return configured;
    }

    private boolean isLocalBrokerReachable(String host, int port) {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress(host, port), 400);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @PostConstruct
    public void startMqttSubscriber() {
        Thread initThread = new Thread(() -> {
            while (!shuttingDown && !Thread.currentThread().isInterrupted()) {
                String activeBroker = resolveActiveBrokerUrl();
                try {
                    String clientId = clientIdPrefix + "_" + System.currentTimeMillis();
                    mqttClient = new MqttClient(activeBroker, clientId, new MemoryPersistence());

                    MqttConnectOptions options = new MqttConnectOptions();
                    options.setCleanSession(true);
                    options.setConnectionTimeout(8);
                    options.setKeepAliveInterval(20);
                    options.setAutomaticReconnect(true);

                    mqttClient.setCallback(new MqttCallbackExtended() {
                        @Override
                        public void connectComplete(boolean reconnect, String serverURI) {
                            log.info("[MQTT GATEWAY] Kết nối thành công tới Broker: {} (reconnect: {})", serverURI, reconnect);
                            try {
                                mqttClient.subscribe(
                                        new String[]{
                                                "iot/sensors/#",
                                                "iot/ltj/sensor/#",
                                                "iot/ltj/uav/telemetry",
                                                "iot/ltj/uav/collected",
                                                "iot/ltj/sync/#"
                                        },
                                        new int[]{1, 1, 1, 1, 1});
                                log.info("[MQTT GATEWAY] Đã đăng ký lắng nghe topics: iot/sensors/#, iot/ltj/sensor/#, iot/ltj/uav/telemetry, iot/ltj/uav/collected, iot/ltj/sync/#");
                            } catch (MqttException e) {
                                log.error("[MQTT GATEWAY] Đăng ký topic thất bại: {}", e.getMessage());
                            }
                        }

                        @Override
                        public void connectionLost(Throwable cause) {
                            log.warn("[MQTT GATEWAY] Mất kết nối tới MQTT Broker: {}", cause != null ? cause.getMessage() : "Unknown");
                        }

                        @Override
                        public void messageArrived(String topic, MqttMessage message) {
                            handleIncomingMqttMessage(topic, message);
                        }

                        @Override
                        public void deliveryComplete(IMqttDeliveryToken token) {
                        }
                    });

                    log.info("[MQTT GATEWAY] Đang kết nối tới MQTT Broker tại {}...", activeBroker);
                    mqttClient.connect(options);
                    return;

                } catch (MqttException e) {
                    log.warn("[MQTT GATEWAY] Chưa thể kết nối MQTT Broker ({}): {}. Tự động thử lại sau 10 giây...",
                            activeBroker, e.getMessage());
                } catch (Exception ex) {
                    log.error("[MQTT GATEWAY] Khởi tạo MQTT Gateway gặp lỗi: {}. Thử lại sau 10 giây...", ex.getMessage());
                }

                try {
                    Thread.sleep(10_000L);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }, "MqttGateway-Init-Thread");
        initThread.setDaemon(true);
        initThread.start();
    }

    void handleIncomingMqttMessage(String topic, MqttMessage message) {
        if (topic == null || topic.isBlank() || message == null) {
            return;
        }
        try {
            String payload = new String(message.getPayload(), StandardCharsets.UTF_8);
            log.debug("[MQTT GATEWAY] Nhận tin từ topic [{}]: {}", topic, payload);

            // 1. Nếu là telemetry từ UAV (LTJ-32)
            if ("iot/ltj/uav/telemetry".equalsIgnoreCase(topic)) {
                UavTelemetryPayload uavPayload = objectMapper.readValue(payload, UavTelemetryPayload.class);
                uavService.ingestRealtimeTelemetry(uavPayload);
                return;
            }

            // 1b. Nếu là sự kiện UAV vừa thu thập gói tin từ trạm cảm biến thực địa qua sóng RF
            if ("iot/ltj/uav/collected".equalsIgnoreCase(topic)) {
                @SuppressWarnings("unchecked")
                Map<String, Object> eventPayload = objectMapper.readValue(payload, Map.class);
                uavService.handleSensorCollectionEvent(eventPayload);
                return;
            }

            // 2. Nếu là gói tin Handshake hoặc Bulk Sync từ UAV ngoại tuyến (LTJ-22, LTJ-25)
            if ("iot/ltj/sync/handshake/request".equalsIgnoreCase(topic)) {
                try {
                    HandshakeRequestDTO handshakeRequest = objectMapper.readValue(payload, HandshakeRequestDTO.class);
                    uavService.processHandshake(handshakeRequest);
                    log.info("[MQTT GATEWAY] Đã xử lý Handshake qua MQTT từ UAV: {}", handshakeRequest.getEffectiveCode());
                } catch (Exception ex) {
                    log.warn("[MQTT GATEWAY] Lỗi xử lý Handshake từ MQTT: {}", ex.getMessage());
                }
                return;
            }
            if ("iot/ltj/sync/bulk".equalsIgnoreCase(topic)) {
                try {
                    BulkSyncPayload bulkPayload = objectMapper.readValue(payload, BulkSyncPayload.class);
                    sensorDataService.syncBulkData(bulkPayload);
                    log.info("[MQTT GATEWAY] Đã tiếp nhận Bulk Sync qua MQTT từ UAV: {}, session: {}", bulkPayload.getUavId(), bulkPayload.getSyncSessionId());
                } catch (Exception ex) {
                    log.warn("[MQTT GATEWAY] Lỗi xử lý Bulk Sync từ MQTT: {}", ex.getMessage());
                }
                return;
            }
            if ("iot/ltj/sync/handshake/complete".equalsIgnoreCase(topic)) {
                log.info("[MQTT GATEWAY] Đã tiếp nhận thông báo kết thúc phiên đồng bộ qua MQTT: {}", payload);
                return;
            }

            // 3. Nếu là telemetry từ cảm biến -> parse JSON hợp lệ trước rồi mới áp dụng Rate Limiting (LTJ-12) & lưu DB
            IoTSimulatorPayload simPayload;
            try {
                simPayload = objectMapper.readValue(payload, IoTSimulatorPayload.class);
            } catch (Exception ex) {
                log.warn("[MQTT GATEWAY] Không thể parse IoTSimulatorPayload từ topic {}: {}", topic, ex.getMessage());
                return;
            }
            if (simPayload == null) {
                return;
            }

            String nodeCode = extractNodeCode(topic, payload);
            if (nodeCode != null) {
                if (isAllowedByRateLimiter(nodeCode)) {
                    log.info("[MQTT GATEWAY][RATE-LIMIT-PASS] Node {}: Bản tin hợp lệ, đang lưu vào DB", nodeCode);
                    sensorDataService.ingestSimulatorPayload(simPayload);
                    log.info("[MQTT GATEWAY] Đã lưu telemetry cảm biến thành công từ node: {}", simPayload.getDeviceId());
                } else {
                    log.debug("[MQTT GATEWAY][RATE-LIMIT-DROP] Node {}: Bỏ qua do gửi dồn dập (< 3000ms)", nodeCode);
                }
            }

        } catch (Exception e) {
            log.error("[MQTT GATEWAY] Lỗi xử lý bản tin MQTT: {}", e.getMessage());
        }
    }

    boolean isAllowedByRateLimiter(String nodeCode) {
        if (nodeCode == null || nodeCode.isBlank()) {
            return false;
        }
        long now = System.currentTimeMillis();
        Long last = lastMessageTimeMap.get(nodeCode);
        if (last == null || (now - last) >= MIN_INTERVAL_MS) {
            lastMessageTimeMap.put(nodeCode, now);
            return true;
        }
        return false;
    }

    void resetRateLimiter() {
        lastMessageTimeMap.clear();
    }

    String extractNodeCode(String topic, String payload) {
        try {
            if (topic != null && topic.contains("/")) {
                String[] parts = topic.split("/");
                String candidate = parts[parts.length - 1].trim();
                if (!candidate.isEmpty()) {
                    return candidate;
                }
            }
        } catch (Exception ignored) {
        }
        return "UNKNOWN_NODE";
    }

    @PreDestroy
    public void cleanup() {
        shuttingDown = true;
        if (mqttClient != null && mqttClient.isConnected()) {
            try {
                mqttClient.disconnect();
                mqttClient.close();
                log.info("[MQTT GATEWAY] Đã ngắt kết nối MQTT sạch sẽ khi tắt server");
            } catch (Exception ignored) {
            }
        }
    }
}
