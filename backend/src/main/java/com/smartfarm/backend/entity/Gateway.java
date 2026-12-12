package com.smartfarm.backend.entity;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import jakarta.persistence.*;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.EqualsAndHashCode;
import lombok.NoArgsConstructor;

@Entity
@Table(name = "gateways")
@Data
@EqualsAndHashCode(callSuper = true)
@NoArgsConstructor
@AllArgsConstructor
@JsonIgnoreProperties({"hibernateLazyInitializer", "handler"})
public class Gateway extends BaseEntity {

    @Column(nullable = false, unique = true, length = 50)
    private String code;

    @Column(length = 100)
    private String name;

    @Column(name = "ip_address")
    private String ipAddress;

    @Column(name = "firmware_version", length = 50)
    private String firmwareVersion;

    private String status; // ACTIVE, INACTIVE, OFFLINE

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "zone_id")
    @JsonIgnoreProperties({"hibernateLazyInitializer", "handler", "sensors", "farm"})
    private Zone zone;

    public Gateway(String code, String ipAddress, String status, Zone zone) {
        this.code = code;
        this.ipAddress = ipAddress;
        this.status = status;
        this.zone = zone;
    }
}
