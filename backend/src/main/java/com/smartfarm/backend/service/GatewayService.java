package com.smartfarm.backend.service;

import com.smartfarm.backend.entity.Gateway;
import com.smartfarm.backend.entity.Sensor;
import com.smartfarm.backend.entity.Zone;
import com.smartfarm.backend.exception.ResourceNotFoundException;
import com.smartfarm.backend.repository.GatewayRepository;
import com.smartfarm.backend.repository.SensorRepository;
import com.smartfarm.backend.repository.ZoneRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

@Service
@RequiredArgsConstructor
public class GatewayService {

    private final GatewayRepository gatewayRepository;
    private final SensorRepository sensorRepository;
    private final ZoneRepository zoneRepository;

    public List<Gateway> getAllGateways() {
        return gatewayRepository.findAll();
    }

    public Gateway getGatewayByCode(String code) {
        return gatewayRepository.findByCode(code)
                .orElseThrow(() -> new ResourceNotFoundException("Gateway", "code", code));
    }

    @Transactional
    public Gateway createGateway(Gateway gateway) {
        if (gateway == null || gateway.getCode() == null || gateway.getCode().isBlank()) {
            throw new IllegalArgumentException("Mã định danh Gateway không được để trống");
        }
        String normalizedCode = gateway.getCode().trim().toUpperCase();
        if (gatewayRepository.existsByCode(normalizedCode)) {
            throw new IllegalArgumentException("Gateway với mã " + normalizedCode + " đã tồn tại");
        }
        gateway.setCode(normalizedCode);
        if (gateway.getName() != null && gateway.getName().isBlank()) {
            gateway.setName(null);
        }
        if (gateway.getFirmwareVersion() != null && gateway.getFirmwareVersion().isBlank()) {
            gateway.setFirmwareVersion(null);
        }
        if (gateway.getStatus() == null || gateway.getStatus().isBlank()) {
            gateway.setStatus("ACTIVE");
        } else {
            gateway.setStatus(gateway.getStatus().trim().toUpperCase());
        }
        if (gateway.getZone() != null && gateway.getZone().getId() != null) {
            Zone zone = zoneRepository.findById(gateway.getZone().getId())
                    .orElseThrow(() -> new ResourceNotFoundException("Zone", "id", gateway.getZone().getId()));
            gateway.setZone(zone);
        } else {
            gateway.setZone(null);
        }
        return gatewayRepository.save(gateway);
    }

    @Transactional
    public Gateway updateGateway(String code, Gateway updates) {
        Gateway gateway = getGatewayByCode(code.trim().toUpperCase());
        if (updates != null) {
            if (updates.getName() != null) {
                gateway.setName(updates.getName().isBlank() ? null : updates.getName().trim());
            }
            if (updates.getIpAddress() != null && !updates.getIpAddress().isBlank()) {
                gateway.setIpAddress(updates.getIpAddress().trim());
            }
            if (updates.getFirmwareVersion() != null) {
                gateway.setFirmwareVersion(updates.getFirmwareVersion().isBlank() ? null : updates.getFirmwareVersion().trim());
            }
            if (updates.getStatus() != null && !updates.getStatus().isBlank()) {
                gateway.setStatus(updates.getStatus().trim().toUpperCase());
            }
            if (updates.getZone() != null && updates.getZone().getId() != null) {
                Zone zone = zoneRepository.findById(updates.getZone().getId())
                        .orElseThrow(() -> new ResourceNotFoundException("Zone", "id", updates.getZone().getId()));
                gateway.setZone(zone);
            } else if (updates.getZone() == null && updates.getIpAddress() != null) {
                gateway.setZone(null);
            }
        }
        return gatewayRepository.save(gateway);
    }

    @Transactional
    public Gateway updateGatewayStatus(String code, String status) {
        if (status == null || status.isBlank()) {
            throw new IllegalArgumentException("Trạng thái Gateway không được để trống");
        }
        Gateway gateway = getGatewayByCode(code);
        gateway.setStatus(status.trim().toUpperCase());
        return gatewayRepository.save(gateway);
    }

    @Transactional
    public void deleteGatewayByCode(String code) {
        Gateway gateway = gatewayRepository.findByCode(code)
                .orElseThrow(() -> new ResourceNotFoundException("Gateway", "code", code));
        gatewayRepository.delete(gateway);
    }

    @Transactional
    public Sensor assignSensorToZone(Long sensorId, Long zoneId) {
        Sensor sensor = sensorRepository.findById(sensorId)
                .orElseThrow(() -> new ResourceNotFoundException("Sensor", "id", sensorId));
        Zone zone = zoneRepository.findById(zoneId)
                .orElseThrow(() -> new ResourceNotFoundException("Zone", "id", zoneId));

        sensor.setZone(zone);
        return sensorRepository.save(sensor);
    }
}
