package com.smartfarm.backend.config;

import com.smartfarm.backend.security.DeviceApiKeyFilter;
import com.smartfarm.backend.security.JwtAuthenticationFilter;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.config.annotation.authentication.configuration.AuthenticationConfiguration;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.annotation.web.configurers.HeadersConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;

@Configuration
@EnableWebSecurity
@EnableMethodSecurity
public class SecurityConfig {

    private final JwtAuthenticationFilter jwtAuthenticationFilter;
    private final DeviceApiKeyFilter deviceApiKeyFilter;

    public SecurityConfig(JwtAuthenticationFilter jwtAuthenticationFilter,
                          DeviceApiKeyFilter deviceApiKeyFilter) {
        this.jwtAuthenticationFilter = jwtAuthenticationFilter;
        this.deviceApiKeyFilter = deviceApiKeyFilter;
    }

    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        http
                .cors(cors -> cors.configurationSource(corsConfigurationSource()))
                .csrf(AbstractHttpConfigurer::disable)
                .headers(headers -> headers.frameOptions(HeadersConfigurer.FrameOptionsConfig::disable))
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .exceptionHandling(ex -> ex
                        .authenticationEntryPoint((request, response, authException) -> {
                            response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
                            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
                            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                            response.getWriter().write("{\"success\":false,\"status\":401,\"message\":\"Yêu cầu đăng nhập (JWT) hoặc khóa xác thực thiết bị (X-Device-Key) hợp lệ\"}");
                        })
                        .accessDeniedHandler((request, response, accessDeniedException) -> {
                            response.setStatus(HttpServletResponse.SC_FORBIDDEN);
                            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
                            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                            response.getWriter().write("{\"success\":false,\"status\":403,\"message\":\"Tài khoản hiện tại không đủ quyền thực hiện thao tác này\"}");
                        })
                )
                .authorizeHttpRequests(auth -> auth
                        // 1. Cổng công khai tối thiểu: Đăng nhập, Health Check, Tài liệu OpenAPI & Kênh WebSocket/SSE handshake
                        .requestMatchers(
                                "/auth/**",
                                "/health",
                                "/swagger-ui/**",
                                "/swagger-ui.html",
                                "/v3/api-docs/**",
                                "/ws-telemetry/**",
                                "/realtime/stream/**"
                        ).permitAll()

                        // 2. Cổng thu nạp thiết bị IoT & UAV Gateway (Yêu cầu X-Device-Key hoặc JWT hợp lệ)
                        .requestMatchers(HttpMethod.GET, "/missions/**")
                        .hasAnyRole("DEVICE", "OPERATOR", "ADMIN", "FARMER")
                        .requestMatchers(HttpMethod.POST,
                                "/sensor-data",
                                "/sensor-data/ingest",
                                "/sensor-data/simulator",
                                "/sensor-data/sync/bulk",
                                "/uavs/handshake",
                                "/uavs/telemetry",
                                "/uav/telemetry",
                                "/missions/*/telemetry",
                                "/missions/*/abort",
                                "/realtime/telemetry/broadcast"
                        ).hasAnyRole("DEVICE", "OPERATOR", "ADMIN", "FARMER")

                        // 3. Thao tác quản trị hệ thống cấp cao: Chỉ Quản trị viên (ROLE_ADMIN)
                        .requestMatchers(HttpMethod.DELETE,
                                "/farms/**",
                                "/zones/**",
                                "/alerts/**"
                        ).hasRole("ADMIN")
                        .requestMatchers("/h2-console/**").hasRole("ADMIN")

                        // 4. Quản trị Nông trại, Khu vực, Ngưỡng cảnh báo & Xử lý Cảnh báo (F03, F08, F09 - Farm Administrator)
                        .requestMatchers(HttpMethod.PUT, "/zones/*/geofence")
                        .hasAnyRole("ADMIN", "OPERATOR", "FARMER")
                        .requestMatchers(HttpMethod.PATCH, "/zones/*/geofence")
                        .hasAnyRole("ADMIN", "OPERATOR", "FARMER")
                        .requestMatchers(HttpMethod.POST, "/farms/**", "/zones/**", "/thresholds/**", "/alerts/**")
                        .hasAnyRole("ADMIN", "FARMER")
                        .requestMatchers(HttpMethod.PUT, "/farms/**", "/zones/**", "/thresholds/**")
                        .hasAnyRole("ADMIN", "FARMER")
                        .requestMatchers(HttpMethod.PATCH, "/alerts/**")
                        .hasAnyRole("ADMIN", "FARMER")
                        .requestMatchers(HttpMethod.DELETE, "/thresholds/**")
                        .hasAnyRole("ADMIN", "FARMER")

                        // 5. Vận hành Thiết bị Cảm biến, Gateway, Đội bay UAV & Nhiệm vụ Bay (F12 -> F17 - UAV & Device Operator + Admin)
                        .requestMatchers(HttpMethod.POST, "/sensors/**", "/uavs/**", "/uav/**", "/gateways/**", "/missions/**")
                        .hasAnyRole("ADMIN", "OPERATOR", "FARMER")
                        .requestMatchers(HttpMethod.PUT, "/sensors/**", "/uavs/**", "/uav/**", "/gateways/**", "/missions/**")
                        .hasAnyRole("ADMIN", "OPERATOR", "FARMER")
                        .requestMatchers(HttpMethod.PATCH, "/sensors/**", "/uavs/**", "/uav/**", "/gateways/**", "/missions/**")
                        .hasAnyRole("ADMIN", "OPERATOR", "FARMER", "DEVICE")
                        .requestMatchers(HttpMethod.DELETE, "/sensors/**", "/uavs/**", "/uav/**", "/gateways/**", "/missions/**")
                        .hasAnyRole("ADMIN", "OPERATOR", "FARMER")

                        // 6. Toàn bộ truy vấn dữ liệu, báo cáo & lịch sử đều bắt buộc xác thực JWT
                        .anyRequest().authenticated()
                );

        http.addFilterBefore(jwtAuthenticationFilter, UsernamePasswordAuthenticationFilter.class);
        http.addFilterBefore(deviceApiKeyFilter, JwtAuthenticationFilter.class);

        return http.build();
    }

    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();
    }

    @Bean
    public AuthenticationManager authenticationManager(AuthenticationConfiguration configuration) throws Exception {
        return configuration.getAuthenticationManager();
    }

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration configuration = new CorsConfiguration();
        configuration.setAllowedOriginPatterns(List.of("*"));
        configuration.setAllowedMethods(Arrays.asList("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"));
        configuration.setAllowedHeaders(Arrays.asList("Authorization", "Content-Type", "Accept", "X-Device-Key"));
        configuration.setExposedHeaders(Arrays.asList("Authorization", "Content-Disposition"));
        configuration.setAllowCredentials(true);

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", configuration);
        return source;
    }
}
