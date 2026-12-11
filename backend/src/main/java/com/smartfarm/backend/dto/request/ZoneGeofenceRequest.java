package com.smartfarm.backend.dto.request;

import jakarta.validation.constraints.NotNull;

public class ZoneGeofenceRequest {

    @NotNull(message = "minLat không được để trống")
    private Double minLat;

    @NotNull(message = "maxLat không được để trống")
    private Double maxLat;

    @NotNull(message = "minLng không được để trống")
    private Double minLng;

    @NotNull(message = "maxLng không được để trống")
    private Double maxLng;

    public ZoneGeofenceRequest() {}

    public ZoneGeofenceRequest(Double minLat, Double maxLat, Double minLng, Double maxLng) {
        this.minLat = minLat;
        this.maxLat = maxLat;
        this.minLng = minLng;
        this.maxLng = maxLng;
    }

    public Double getMinLat() { return minLat; }
    public void setMinLat(Double minLat) { this.minLat = minLat; }

    public Double getMaxLat() { return maxLat; }
    public void setMaxLat(Double maxLat) { this.maxLat = maxLat; }

    public Double getMinLng() { return minLng; }
    public void setMinLng(Double minLng) { this.minLng = minLng; }

    public Double getMaxLng() { return maxLng; }
    public void setMaxLng(Double maxLng) { this.maxLng = maxLng; }
}
