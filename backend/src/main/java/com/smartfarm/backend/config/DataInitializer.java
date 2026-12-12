package com.smartfarm.backend.config;

import com.smartfarm.backend.entity.*;
import com.smartfarm.backend.repository.*;
import org.slf4j.Logger;
import org.springframework.beans.factory.annotation.Autowired;
import org.slf4j.LoggerFactory;
import org.springframework.boot.CommandLineRunner;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.Statement;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Khởi tạo danh mục hạ tầng nền tảng cho hệ thống Smart Farm.
 * Chỉ khởi tạo tài khoản phân quyền, phân khu canh tác, cấu hình ngưỡng an toàn và danh bạ thiết bị đã đăng ký.
 * Tuyệt đối không sinh dữ liệu đo (SensorData) giả lập; mọi thiết bị khởi đầu ở trạng thái ngoại tuyến
 * cho đến khi nhận tín hiệu thực tế từ cảm biến IoT hoặc Gateway UAV.
 */
@Component
public class DataInitializer implements CommandLineRunner {

    private static final Logger log = LoggerFactory.getLogger(DataInitializer.class);

    private final RoleRepository roleRepository;
    private final UserRepository userRepository;
    private final FarmRepository farmRepository;
    private final ZoneRepository zoneRepository;
    private final SensorRepository sensorRepository;
    private final SensorDataRepository sensorDataRepository;
    private final AlertRepository alertRepository;
    private final ThresholdRepository thresholdRepository;
    private final PasswordEncoder passwordEncoder;
    private final UavRepository uavRepository;
    private final GatewayRepository gatewayRepository;
    private final MissionRepository missionRepository;

    @Autowired(required = false)
    private DataSource dataSource;

    public DataInitializer(RoleRepository roleRepository,
                           UserRepository userRepository,
                           FarmRepository farmRepository,
                           ZoneRepository zoneRepository,
                           SensorRepository sensorRepository,
                           SensorDataRepository sensorDataRepository,
                           AlertRepository alertRepository,
                           ThresholdRepository thresholdRepository,
                           PasswordEncoder passwordEncoder,
                           UavRepository uavRepository,
                           GatewayRepository gatewayRepository,
                           MissionRepository missionRepository) {
        this.roleRepository = roleRepository;
        this.userRepository = userRepository;
        this.farmRepository = farmRepository;
        this.zoneRepository = zoneRepository;
        this.sensorRepository = sensorRepository;
        this.sensorDataRepository = sensorDataRepository;
        this.alertRepository = alertRepository;
        this.thresholdRepository = thresholdRepository;
        this.passwordEncoder = passwordEncoder;
        this.uavRepository = uavRepository;
        this.gatewayRepository = gatewayRepository;
        this.missionRepository = missionRepository;
    }

    @Override
    @Transactional
    public void run(String... args) {
        log.info("Kiểm tra và khởi tạo danh mục hạ tầng Smart Farm...");
        purgeLegacyUnsupportedSensorTypes();
        purgeStaleHeartbeatSyncLogs();

        // 1. Khởi tạo Roles chuẩn theo đề tài (ROLE_ADMIN, ROLE_OPERATOR, ROLE_FARMER, ROLE_DEV)
        Arrays.stream(RoleName.values()).forEach(roleName -> {
            if (roleRepository.findByName(roleName).isEmpty()) {
                roleRepository.save(new Role(roleName));
            }
        });

        Role adminRole = roleRepository.findByName(RoleName.ROLE_ADMIN).orElse(null);
        Role operatorRole = roleRepository.findByName(RoleName.ROLE_OPERATOR).orElse(null);
        Role farmerRole = roleRepository.findByName(RoleName.ROLE_FARMER).orElse(null);

        // 2. Tài khoản Quản trị viên nông trại (Farm Administrator)
        User adminUser = ensureAccount("admin", "admin@smartfarm.com", "admin123",
                "Quản Trị Viên Nông Trại", adminRole);

        // 3. Tài khoản Người trực trạm / Vận hành UAV tại 3 khu vực nông trại
        ensureAccount("operator", "operator@smartfarm.com", "operator123",
                "Kỹ Thuật Viên Trực Trạm Khu 1 (Đà Lạt)", operatorRole);
        ensureAccount("operator2", "operator2@smartfarm.com", "operator123",
                "Kỹ Thuật Viên Trực Trạm Khu 2 (Đồng Nai)", operatorRole);
        ensureAccount("operator3", "operator3@smartfarm.com", "operator123",
                "Kỹ Thuật Viên Trực Trạm Khu 3 (Sơn La)", operatorRole);

        // 4. Tài khoản Chủ trang trại
        User farmerUser = ensureAccount("farmer", "farmer@smartfarm.com", "farmer123",
                "Chủ Trang Trại Nguyễn Văn A", farmerRole);

        // 5. Khởi tạo Trang trại & 3 Phân khu canh tác
        List<Zone> zones = zoneRepository.findAll();
        if (farmRepository.count() == 0 && (farmerUser != null || adminUser != null)) {
            User owner = farmerUser != null ? farmerUser : adminUser;
            Farm farm = new Farm(
                    "Chuỗi Nông Trại Thông Minh 3 Miền",
                    "Đà Lạt • Đồng Nai • Mộc Châu (Sơn La)",
                    150000.0,
                    owner
            );
            Farm savedFarm = farmRepository.save(farm);

            Zone zone1 = new Zone("Khu Vực 1 - Đà Lạt (Lâm Đồng)", "Dâu Tây Nhật Bản", savedFarm);
            zone1.setMinLat(11.9382); zone1.setMaxLat(11.9406);
            zone1.setMinLng(108.4646); zone1.setMaxLng(108.4680);

            Zone zone2 = new Zone("Khu Vực 2 - Đồng Nai (Đông Nam Bộ)", "Sầu Riêng & Bưởi Da Xanh", savedFarm);
            zone2.setMinLat(10.9328); zone2.setMaxLat(10.9382);
            zone2.setMinLng(107.2312); zone2.setMaxLng(107.2336);

            Zone zone3 = new Zone("Khu Vực 3 - Sơn La (Mộc Châu)", "Chè Ô Long & Rau Ôn Đới", savedFarm);
            zone3.setMinLat(20.8273); zone3.setMaxLat(20.8306);
            zone3.setMinLng(104.6433); zone3.setMaxLng(104.6458);

            zones = zoneRepository.saveAll(Arrays.asList(zone1, zone2, zone3));
            log.info("Đã khởi tạo 3 Khu vực: Đà Lạt, Đồng Nai, Sơn La");
        } else if (zones.size() >= 3) {
            Zone z1 = zones.get(0);
            Zone z2 = zones.get(1);
            Zone z3 = zones.get(2);
            boolean updated = false;
            if (z1.getName() != null && (z1.getName().contains("Dâu Tây Thủy Canh") || !z3.getName().contains("Sơn La (Mộc Châu)"))) {
                z1.setName("Khu Vực 1 - Đà Lạt (Lâm Đồng)");
                z1.setCropType("Dâu Tây Nhật Bản");
                z2.setName("Khu Vực 2 - Đồng Nai (Đông Nam Bộ)");
                z2.setCropType("Sầu Riêng & Bưởi Da Xanh");
                z3.setName("Khu Vực 3 - Sơn La (Mộc Châu)");
                z3.setCropType("Chè Ô Long & Rau Ôn Đới");
                updated = true;
            }
            if (z1.getMinLat() == null) {
                z1.setMinLat(11.9382); z1.setMaxLat(11.9406);
                z1.setMinLng(108.4646); z1.setMaxLng(108.4680);
                updated = true;
            }
            if (z2.getMinLat() == null) {
                z2.setMinLat(10.9328); z2.setMaxLat(10.9382);
                z2.setMinLng(107.2312); z2.setMaxLng(107.2336);
                updated = true;
            }
            if (z3.getMinLat() == null) {
                z3.setMinLat(20.8273); z3.setMaxLat(20.8306);
                z3.setMinLng(104.6433); z3.setMaxLng(104.6458);
                updated = true;
            }
            if (updated) {
                zones = zoneRepository.saveAll(Arrays.asList(z1, z2, z3));
            }
        }

        // 6. Khởi tạo Ngưỡng cảnh báo an toàn mặc định cho đủ 5 chỉ số trên từng Zone (F09)
        if (!zones.isEmpty()) {
            Object[][] defaultThresholds = {
                    { SensorType.TEMPERATURE,   10.0, 18.0, 32.0, 40.0 },
                    { SensorType.HUMIDITY,      30.0, 50.0, 85.0, 95.0 },
                    { SensorType.SOIL_MOISTURE, 20.0, 40.0, 80.0, 95.0 },
                    { SensorType.LIGHT,          0.0, 200.0, 80000.0, 100000.0 },
                    { SensorType.PH,             4.5, 5.5, 7.0, 8.0 }
            };
            List<Threshold> thresholdsToSave = new ArrayList<>();
            for (Zone zone : zones) {
                for (Object[] d : defaultThresholds) {
                    SensorType type = (SensorType) d[0];
                    if (thresholdRepository.findByZoneIdAndSensorType(zone.getId(), type).isEmpty()) {
                        Threshold t = new Threshold(type, (Double) d[2], (Double) d[3], zone);
                        t.setCriticalMin((Double) d[1]);
                        t.setCriticalMax((Double) d[4]);
                        t.setTimeoutSeconds(300);
                        t.setBatteryLowThreshold(20.0);
                        t.setEnabled(true);
                        thresholdsToSave.add(t);
                    }
                }
            }
            if (!thresholdsToSave.isEmpty()) {
                thresholdRepository.saveAll(thresholdsToSave);
                log.info("Đã khởi tạo {} quy tắc ngưỡng cảnh báo mặc định cho 3 Zone", thresholdsToSave.size());
            }
        }

        // 7. Đăng ký 5 nút cảm biến trải dài nhau cho mỗi khu (3 khu x 5 cảm biến = 15 cảm biến, mặc định INACTIVE)
        if (!zones.isEmpty()) {
            Zone z1 = zones.get(0);
            Zone z2 = zones.size() > 1 ? zones.get(1) : z1;
            Zone z3 = zones.size() > 2 ? zones.get(2) : z1;

            // Dọn dẹp các node pH cũ bị trùng mã slot 003 và các node WATER cũ
            List<String> deprecatedCodes = Arrays.asList(
                    "DEV-Z1-003-PH", "DEV-Z2-003-PH", "DEV-Z3-003-PH",
                    "DEV-Z1-006-WATER", "DEV-Z2-006-WATER", "DEV-Z3-006-WATER"
            );
            for (String deprecatedCode : deprecatedCodes) {
                sensorRepository.findBySensorCode(deprecatedCode).ifPresent(sensor -> {
                    sensorDataRepository.deleteBySensorId(sensor.getId());
                    alertRepository.deleteBySensorId(sensor.getId());
                    sensorRepository.delete(sensor);
                    log.info("Đã xóa cảm biến cũ {}", deprecatedCode);
                });
            }

            // Tự động bổ sung nếu thiếu bất kỳ trạm nào trong 15 trạm 3 miền (5 thông số / khu)
            List<Sensor> targetNodes = Arrays.asList(
                    buildOfflineSensor("DEV-Z1-001-TEMP",  "Trạm 1 Đà Lạt (Nhiệt độ)",   SensorType.TEMPERATURE,   z1, 11.938600, 108.465000),
                    buildOfflineSensor("DEV-Z1-002-HUM",   "Trạm 2 Đà Lạt (Độ ẩm KK)",   SensorType.HUMIDITY,      z1, 11.939100, 108.465800),
                    buildOfflineSensor("DEV-Z1-003-SOIL",  "Trạm 3 Đà Lạt (Độ ẩm đất)",  SensorType.SOIL_MOISTURE, z1, 11.939600, 108.466600),
                    buildOfflineSensor("DEV-Z1-004-LIGHT", "Trạm 4 Đà Lạt (Ánh sáng)",   SensorType.LIGHT,         z1, 11.940100, 108.467400),
                    buildOfflineSensor("DEV-Z1-005-PH",    "Trạm 5 Đà Lạt (Độ pH)",      SensorType.PH,            z1, 11.940600, 108.468200),

                    buildOfflineSensor("DEV-Z2-001-TEMP",  "Trạm 1 Đồng Nai (Nhiệt độ)",  SensorType.TEMPERATURE,   z2, 10.933400, 107.232300),
                    buildOfflineSensor("DEV-Z2-002-HUM",   "Trạm 2 Đồng Nai (Độ ẩm KK)",  SensorType.HUMIDITY,      z2, 10.934800, 107.232300),
                    buildOfflineSensor("DEV-Z2-003-SOIL",  "Trạm 3 Đồng Nai (Độ ẩm đất)", SensorType.SOIL_MOISTURE, z2, 10.936200, 107.232300),
                    buildOfflineSensor("DEV-Z2-004-LIGHT", "Trạm 4 Đồng Nai (Ánh sáng)",  SensorType.LIGHT,         z2, 10.937600, 107.232300),
                    buildOfflineSensor("DEV-Z2-005-PH",    "Trạm 5 Đồng Nai (Độ pH)",     SensorType.PH,            z2, 10.939000, 107.232300),

                    buildOfflineSensor("DEV-Z3-001-TEMP",  "Trạm 1 Sơn La (Nhiệt độ)",    SensorType.TEMPERATURE,   z3, 20.830000, 104.644100),
                    buildOfflineSensor("DEV-Z3-002-HUM",   "Trạm 2 Sơn La (Độ ẩm KK)",    SensorType.HUMIDITY,      z3, 20.829300, 104.644400),
                    buildOfflineSensor("DEV-Z3-003-SOIL",  "Trạm 3 Sơn La (Độ ẩm đất)",   SensorType.SOIL_MOISTURE, z3, 20.828600, 104.644700),
                    buildOfflineSensor("DEV-Z3-004-LIGHT", "Trạm 4 Sơn La (Ánh sáng)",    SensorType.LIGHT,         z3, 20.827900, 104.645000),
                    buildOfflineSensor("DEV-Z3-005-PH",    "Trạm 5 Sơn La (Độ pH)",       SensorType.PH,            z3, 20.827200, 104.645300)
            );

            for (Sensor target : targetNodes) {
                if (sensorRepository.findBySensorCode(target.getSensorCode()).isEmpty()) {
                    sensorRepository.save(target);
                }
            }

            // Trải đều tọa độ cho toàn bộ cảm biến hiện có và đưa về INACTIVE khi khởi động server
            // cho đến khi nhận tín hiệu thực tế từ IoT Simulator hoặc UAV
            List<Sensor> existingSensors = sensorRepository.findAll();
            boolean updated = false;
            for (Sensor s : existingSensors) {
                if (s.getStatus() != SensorStatus.INACTIVE) {
                    s.setStatus(SensorStatus.INACTIVE);
                    updated = true;
                }
                String code = s.getSensorCode();
                if (code == null) continue;
                double[] coords = resolveSpreadCoordinates(code);
                if (coords != null) {
                    s.setLatitude(coords[0]);
                    s.setLongitude(coords[1]);
                    updated = true;
                }
            }
            if (updated) {
                sensorRepository.saveAll(existingSensors);
            }
            log.info("Đã đồng bộ tọa độ trải dài cho {} nút cảm biến tại 3 khu vực (Đà Lạt, Đồng Nai, Sơn La)", existingSensors.size());
        }

        // 8. Đăng ký 1 UAV cho mỗi khu vực (Đà Lạt, Đồng Nai, Sơn La), Gateway và kế hoạch Mission mẫu
        Uav uav1 = ensureUav(
                "UAV-ALPHA-01",
                "UAV Thu Thập Alpha 01",
                "DJI Matrice 300 RTK",
                "UAV-TOKEN-ALPHA-01",
                11.9389,
                108.4654,
                100.0
        );
        Uav uav2 = ensureUav(
                "UAV-BETA-02",
                "UAV Thu Thập Beta 02",
                "DJI Agras T30",
                "UAV-TOKEN-BETA-02",
                10.9334,
                107.2319,
                96.0
        );
        Uav uav3 = ensureUav(
                "UAV-GAMMA-03",
                "UAV Thu Thập Gamma 03",
                "DJI Mavic 3 Multispectral",
                "UAV-TOKEN-GAMMA-03",
                20.8300,
                104.6437,
                98.0
        );

        if (gatewayRepository.count() == 0) {
            Gateway gw = new Gateway();
            gw.setCode("GW-01");
            gw.setIpAddress("192.168.1.100");
            gw.setStatus("OFFLINE");
            gatewayRepository.save(gw);
        }

        if (!zones.isEmpty()) {
            Long z1Id = zones.get(0).getId();
            Long z2Id = zones.size() > 1 ? zones.get(1).getId() : z1Id;
            Long z3Id = zones.size() > 2 ? zones.get(2).getId() : z1Id;

            List<Mission> existingMissions = missionRepository.findAll();
            Set<String> officialUavCodes = Set.of(
                    uav1.getCode().toUpperCase(),
                    uav2.getCode().toUpperCase(),
                    uav3.getCode().toUpperCase()
            );
            List<Mission> orphanMissions = existingMissions.stream()
                    .filter(m -> {
                        String code = m.getUav() != null ? m.getUav().getCode() : m.getUavId();
                        return code == null || !officialUavCodes.contains(code.trim().toUpperCase());
                    })
                    .toList();
            if (!orphanMissions.isEmpty()) {
                missionRepository.deleteAll(orphanMissions);
                existingMissions = missionRepository.findAll();
                log.info("[DATA-INIT] Đã dọn dẹp {} mission lạc loài không thuộc 3 UAV chính thức", orphanMissions.size());
            }

            ensureMissionForUav(existingMissions, uav1, "Mission-DaLat-Survey", z1Id, new double[][]{
                    {11.9389, 108.4654, 30.0, 8.0},
                    {11.9402, 108.4658, 50.0, 10.0},
                    {11.9401, 108.4676, 50.0, 8.0},
                    {11.9390, 108.4672, 20.0, 5.0}
            });
            ensureMissionForUav(existingMissions, uav2, "Mission-DongNai-Survey", z2Id, new double[][]{
                    {10.9334, 107.2319, 35.0, 9.0},
                    {10.9376, 107.2319, 50.0, 9.5},
                    {10.9376, 107.2328, 50.0, 9.0},
                    {10.9334, 107.2328, 25.0, 6.0}
            });
            ensureMissionForUav(existingMissions, uav3, "Mission-SonLa-Survey", z3Id, new double[][]{
                    {20.8300, 104.6437, 30.0, 7.5},
                    {20.8279, 104.6444, 45.0, 8.0},
                    {20.8282, 104.6454, 50.0, 8.0},
                    {20.8302, 104.6448, 25.0, 5.0}
            });
        }
        log.info("[DATA-INIT] Đã đồng bộ 3 UAV và kế hoạch bay cho 3 khu vực (Đà Lạt, Đồng Nai, Sơn La)");
    }

    private Uav ensureUav(String code,
                          String name,
                          String model,
                          String token,
                          double stationLat,
                          double stationLng,
                          double battery) {
        return uavRepository.findByCode(code).map(existing -> {
            // Nếu UAV đang ở trạng thái IDLE / ngoại tuyến tại trạm, đặt đúng tọa độ trạm xuất kích (WP-01)
            if ("IDLE".equalsIgnoreCase(existing.getStatus()) && !Boolean.TRUE.equals(existing.getIsConnected())) {
                existing.setLatitude(stationLat);
                existing.setLongitude(stationLng);
                return uavRepository.save(existing);
            }
            return existing;
        }).orElseGet(() -> {
            Uav uav = new Uav();
            uav.setCode(code);
            uav.setName(name);
            uav.setModel(model);
            uav.setStatus("IDLE");
            uav.setToken(token);
            uav.setIsConnected(false);
            uav.setLatitude(stationLat);
            uav.setLongitude(stationLng);
            uav.setAltitude(0.0);
            uav.setSpeed(0.0);
            uav.setBatteryLevel(battery);
            return uavRepository.save(uav);
        });
    }

    private void ensureMissionForUav(List<Mission> existingMissions,
                                     Uav uav,
                                     String missionName,
                                     Long zoneId,
                                     double[][] coords) {
        boolean hasMission = existingMissions.stream()
                .anyMatch(m -> uav.getCode().equalsIgnoreCase(m.getUavId())
                        || missionName.equalsIgnoreCase(m.getName())
                        || (m.getUavId() == null && m.getUav() != null && uav.getCode().equalsIgnoreCase(m.getUav().getCode())));
        if (hasMission) {
            return;
        }
        Mission mission = new Mission();
        mission.setName(missionName);
        mission.setStatus("CREATED");
        mission.setUav(uav);
        mission.setUavId(uav.getCode());
        mission.setZoneId(zoneId);
        mission.setCurrentWaypointOrder(1);
        mission.setCompletedWaypoints(0);
        mission.setTotalWaypoints(coords.length);
        mission.setProgressPercent(0.0);

        String[] types = {"TAKEOFF", "NORMAL", "HOVER", "LANDING"};
        List<Waypoint> wps = new ArrayList<>();
        for (int i = 0; i < coords.length; i++) {
            String wpType = i < types.length ? types[i] : "NORMAL";
            wps.add(new Waypoint(i + 1, coords[i][0], coords[i][1], coords[i][2], coords[i][3], wpType, "PENDING", mission));
        }
        mission.setWaypoints(wps);
        missionRepository.save(mission);
    }

    private User ensureAccount(String username, String email, String rawPassword, String fullName, Role role) {
        return userRepository.findByUsername(username).orElseGet(() -> {
            User user = new User(username, email, passwordEncoder.encode(rawPassword), fullName);
            Set<Role> roles = new HashSet<>();
            if (role != null) {
                roles.add(role);
            }
            user.setRoles(roles);
            return userRepository.save(user);
        });
    }

    private Sensor buildOfflineSensor(String code, String name, SensorType type, Zone zone, double lat, double lng) {
        Sensor s = new Sensor(code, name, type, zone, lat, lng);
        s.setStatus(SensorStatus.INACTIVE);
        return s;
    }

    private void purgeLegacyUnsupportedSensorTypes() {
        if (dataSource == null) {
            return;
        }
        String[] statements = {
                "DELETE FROM \"thresholds\" WHERE \"sensor_type\" IN ('CO2', 'WATER_LEVEL')",
                "DELETE FROM \"sensor_data\" WHERE \"sensor_id\" IN (SELECT \"id\" FROM \"sensors\" WHERE \"sensor_type\" IN ('CO2', 'WATER_LEVEL'))",
                "DELETE FROM \"alerts\" WHERE \"sensor_id\" IN (SELECT \"id\" FROM \"sensors\" WHERE \"sensor_type\" IN ('CO2', 'WATER_LEVEL'))",
                "DELETE FROM \"sensors\" WHERE \"sensor_type\" IN ('CO2', 'WATER_LEVEL')"
        };
        try (Connection conn = dataSource.getConnection(); Statement st = conn.createStatement()) {
            // Gỡ bỏ ràng buộc CHECK enum cũ trên cột sensor_type (nếu DB đã tạo từ phiên bản chưa có WATER_LEVEL)
            try (var rs = st.executeQuery(
                    "SELECT TABLE_NAME, CONSTRAINT_NAME FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS " +
                    "WHERE CONSTRAINT_TYPE = 'CHECK' AND LOWER(TABLE_NAME) IN ('sensors', 'thresholds', 'alerts')")) {
                List<String> dropSqls = new ArrayList<>();
                while (rs.next()) {
                    String tbl = rs.getString(1);
                    String con = rs.getString(2);
                    dropSqls.add("ALTER TABLE \"" + tbl + "\" DROP CONSTRAINT IF EXISTS \"" + con + "\"");
                }
                for (String dropSql : dropSqls) {
                    try {
                        st.execute(dropSql);
                    } catch (Exception ignored) {
                        // Bỏ qua nếu hệ quản trị CSDL không hỗ trợ cú pháp này
                    }
                }
            } catch (Exception ignored) {
                // Bỏ qua nếu không truy vấn được INFORMATION_SCHEMA
            }
            for (String sql : statements) {
                try {
                    st.executeUpdate(sql);
                } catch (Exception ex) {
                    log.debug("Bỏ qua câu lệnh dọn dẹp legacy sensor types ({}): {}", sql, ex.getMessage());
                }
            }
        } catch (Exception ex) {
            log.debug("Không thể mở kết nối dọn dẹp legacy sensor types: {}", ex.getMessage());
        }
    }

    private void purgeStaleHeartbeatSyncLogs() {
        if (dataSource == null) {
            return;
        }
        String sql = "DELETE FROM \"sync_logs\" WHERE \"status\" = 'SUCCESS' "
                + "AND (\"total_records\" IS NULL OR \"total_records\" = 0) "
                + "AND (\"synced_records\" IS NULL OR \"synced_records\" = 0) "
                + "AND \"message\" LIKE 'Xác thực bắt tay thành công%'";
        try (Connection conn = dataSource.getConnection(); Statement st = conn.createStatement()) {
            int deleted = st.executeUpdate(sql);
            if (deleted > 0) {
                log.info("[CLEANUP] Đã dọn {} bản ghi SyncLog heartbeat dư thừa để giải phóng bộ nhớ.", deleted);
            }
        } catch (Exception ex) {
            log.debug("Bỏ qua dọn dẹp SyncLog heartbeat cũ: {}", ex.getMessage());
        }
    }

    private double[] resolveSpreadCoordinates(String code) {
        int slot = 0;
        if (code.contains("-002") || code.endsWith("-HUM")) slot = 1;
        else if (code.contains("-003") || code.endsWith("-SOIL")) slot = 2;
        else if (code.contains("-004") || code.endsWith("-LIGHT")) slot = 3;
        else if (code.contains("-005") || code.endsWith("-PH")) slot = 4;

        if (code.startsWith("DEV-Z1-")) {
            return new double[]{
                    11.938600 + slot * 0.000500,
                    108.465000 + slot * 0.000800
            };
        } else if (code.startsWith("DEV-Z2-")) {
            return new double[]{
                    10.933400 + slot * 0.001400,
                    107.232300
            };
        } else if (code.startsWith("DEV-Z3-")) {
            return new double[]{
                    20.830000 - slot * 0.000700,
                    104.644100 + slot * 0.000300
            };
        }
        return null;
    }
}
