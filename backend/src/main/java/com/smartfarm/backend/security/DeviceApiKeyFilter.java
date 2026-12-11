package com.smartfarm.backend.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.authentication.WebAuthenticationDetailsSource;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;

/**
 * Bộ lọc xác thực khóa thiết bị phần cứng IoT & UAV Gateway (F18).
 * Cho phép nút cảm biến và Gateway UAV gọi các cổng thu nạp viễn trắc bằng header X-Device-Key
 * mà không cần chia sẻ JWT của người dùng quản trị.
 */
@Component
public class DeviceApiKeyFilter extends OncePerRequestFilter {

    public static final String DEVICE_KEY_HEADER = "X-Device-Key";

    @Value("${app.device.api-key:SF-IOT-GATEWAY-KEY-2026}")
    private String configuredDeviceApiKey;

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain filterChain) throws ServletException, IOException {
        if (SecurityContextHolder.getContext().getAuthentication() == null) {
            String providedKey = request.getHeader(DEVICE_KEY_HEADER);
            if (StringUtils.hasText(providedKey)
                    && StringUtils.hasText(configuredDeviceApiKey)
                    && MessageDigest.isEqual(
                            providedKey.trim().getBytes(StandardCharsets.UTF_8),
                            configuredDeviceApiKey.trim().getBytes(StandardCharsets.UTF_8))) {

                UsernamePasswordAuthenticationToken deviceAuth = new UsernamePasswordAuthenticationToken(
                        "iot-gateway-device",
                        null,
                        List.of(new SimpleGrantedAuthority("ROLE_DEVICE"))
                );
                deviceAuth.setDetails(new WebAuthenticationDetailsSource().buildDetails(request));
                SecurityContextHolder.getContext().setAuthentication(deviceAuth);
            }
        }

        filterChain.doFilter(request, response);
    }
}
