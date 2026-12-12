// Dev 3 - Sprint 6 - Task LTJ-28: Widget Cảnh báo Đỏ & Toast Notification

import { useEffect, useRef, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { AlertTriangle, Bell, BellOff, CheckCircle, Flame, X } from 'lucide-react';
import type { AppDispatch } from '../store';
import type { AlertItem } from '../types/alert';
import {
  initThresholdAlertModule,
  selectAlertSummaryStats,
  selectFilteredAlerts,
  triggerExtremeTelemetryBurst,
  acknowledgeAlertById,
} from '../store/slices/alertSlice';
import { telemetrySocketClient } from '../services/telemetrySocketClient';
import './RedAlertToastWidget.css';

interface Props {
  onNavigateAlertsPage?: () => void;
  canTestAlert?: boolean;
}

const TOAST_MUTE_STORAGE_KEY = 'uav_alert_toasts_muted';
const AUTO_DISMISS_MS = 6000;
const SENSOR_COOLDOWN_MS = 60000;
const MAX_VISIBLE_TOASTS = 2;

// Lưu trạng thái cấp module để không hiện lại backlog khi chuyển tab
const seenAlertIds = new Set<number>();
const lastToastBySensor = new Map<string, number>();
let hasSeededInitialAlerts = false;

export default function RedAlertToastWidget({ onNavigateAlertsPage, canTestAlert = false }: Props) {
  const dispatch = useDispatch<AppDispatch>();
  const stats = useSelector(selectAlertSummaryStats);
  const alerts = useSelector(selectFilteredAlerts);

  const [visibleToasts, setVisibleToasts] = useState<AlertItem[]>([]);
  const [isMuted, setIsMuted] = useState<boolean>(() => {
    try {
      return localStorage.getItem(TOAST_MUTE_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const forceShowTestRef = useRef(false);

  // 1. Tải dữ liệu cảnh báo khi mở Dashboard & tự động bắt sóng SSE khi IoT Simulator bắn cảnh báo cực đoan
  useEffect(() => {
    dispatch(initThresholdAlertModule());
    telemetrySocketClient.connect();
    const unsub = telemetrySocketClient.subscribeAlerts(() => {
      dispatch(initThresholdAlertModule());
    });
    return () => unsub();
  }, [dispatch]);

  // 2. Chỉ hiển thị Toast cho cảnh báo MỚI phát sinh (không đổ lại backlog cũ) và có cooldown chống spam
  useEffect(() => {
    if (alerts.length === 0) return;

    if (!hasSeededInitialAlerts) {
      alerts.forEach((a) => seenAlertIds.add(a.id));
      hasSeededInitialAlerts = true;
      return;
    }

    const now = Date.now();
    const forceShow = forceShowTestRef.current;
    const newlyArrived: AlertItem[] = [];

    for (const alert of alerts) {
      if (seenAlertIds.has(alert.id)) continue;
      seenAlertIds.add(alert.id);

      if (alert.status !== 'OPEN' || isMuted) continue;

      const sensorKey = `${alert.sensorCode}:${alert.alertLevel}`;
      const lastShown = lastToastBySensor.get(sensorKey) ?? 0;
      if (!forceShow && now - lastShown < SENSOR_COOLDOWN_MS) {
        continue;
      }

      lastToastBySensor.set(sensorKey, now);
      newlyArrived.push(alert);
    }

    if (forceShow && newlyArrived.length > 0) {
      forceShowTestRef.current = false;
    }

    if (newlyArrived.length > 0) {
      setVisibleToasts((prev) => {
        const existingIds = new Set(prev.map((t) => t.id));
        const merged = [
          ...newlyArrived.filter((t) => !existingIds.has(t.id)),
          ...prev,
        ];
        return merged.slice(0, MAX_VISIBLE_TOASTS);
      });
    }
  }, [alerts, isMuted]);

  // 3. Tự động ẩn Toast sau 6 giây
  useEffect(() => {
    if (visibleToasts.length === 0) return;

    const timers = visibleToasts.map((toast) =>
      window.setTimeout(() => {
        setVisibleToasts((prev) => prev.filter((t) => t.id !== toast.id));
      }, AUTO_DISMISS_MS)
    );

    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [visibleToasts]);

  // Đóng 1 thẻ Toast trên màn hình
  const handleCloseToast = (id: number) => {
    setVisibleToasts((prev) => prev.filter((t) => t.id !== id));
  };

  // Đóng tất cả Toast đang hiện
  const handleCloseAllToasts = () => {
    setVisibleToasts([]);
  };

  // Bật / tắt thông báo nổi
  const handleToggleMute = () => {
    setIsMuted((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(TOAST_MUTE_STORAGE_KEY, String(next));
      } catch {
        // Bỏ qua nếu trình duyệt chặn localStorage
      }
      if (next) {
        setVisibleToasts([]);
      }
      return next;
    });
  };

  // Xác nhận đã đọc cảnh báo
  const handleAcknowledge = (id: number) => {
    dispatch(acknowledgeAlertById(id));
    handleCloseToast(id);
  };

  // Lấy cảnh báo nguy hiểm nhất đang mở để hiện lên thanh Widget Đỏ
  const topAlert = alerts.find((a) => a.status === 'OPEN');

  return (
    <>
      {/* 1. THANH WIDGET CẢNH BÁO ĐỎ TRÊN ĐẦU DASHBOARD */}
      <div
        className={`red-alert-bar ${
          stats.criticalOpenCount > 0
            ? 'critical'
            : stats.openCount > 0
              ? 'warning'
              : 'normal'
        }`}
      >
        <div className="red-alert-info">
          <AlertTriangle size={20} />
          <div>
            <strong>
              {stats.criticalOpenCount > 0
                ? `CẢNH BÁO ĐỎ KHẨN CẤP (${stats.criticalOpenCount} CRITICAL)`
                : stats.openCount > 0
                  ? `CẢNH BÁO VƯỢT NGƯỠNG (${stats.openCount} ĐANG MỞ)`
                  : 'HỆ THỐNG AN TOÀN'}
            </strong>
            <p>
              {topAlert
                ? `[${topAlert.sensorCode} - ${topAlert.zoneName}] ${topAlert.message}`
                : 'Tất cả chỉ số cảm biến và pin UAV đều trong ngưỡng bình thường.'}
            </p>
          </div>
        </div>

        <div className="red-alert-buttons">
          <button
            type="button"
            className={`btn-mute-toast ${isMuted ? 'is-muted' : ''}`}
            onClick={handleToggleMute}
            title={
              isMuted
                ? 'Đang tắt thông báo nổi góc phải (bấm để bật lại)'
                : 'Tạm tắt các hộp thông báo nổi góc phải'
            }
          >
            {isMuted ? <BellOff size={15} /> : <Bell size={15} />}
            {isMuted ? 'Đang tắt Popup' : 'Tắt Popup'}
          </button>

          {canTestAlert && (
            <button
              type="button"
              className="btn-test-alert"
              onClick={() => {
                forceShowTestRef.current = true;
                dispatch(triggerExtremeTelemetryBurst());
              }}
            >
              <Flame size={15} />
              Test Cảnh báo Đỏ (60°C)
            </button>
          )}

          {onNavigateAlertsPage && (
            <button
              type="button"
              className="btn-goto-alert"
              onClick={onNavigateAlertsPage}
            >
              Xem chi tiết ({stats.openCount})
            </button>
          )}
        </div>
      </div>

      {/* 2. TOAST NOTIFICATION NỔI Ở GÓC PHẢI MÀN HÌNH */}
      {visibleToasts.length > 0 && (
        <div className="toast-container">
          {visibleToasts.length > 1 && (
            <div className="toast-toolbar">
              <button
                type="button"
                className="btn-close-all-toasts"
                onClick={handleCloseAllToasts}
              >
                <X size={13} /> Đóng tất cả ({visibleToasts.length})
              </button>
            </div>
          )}
          {visibleToasts.map((toast) => (
            <div
              key={toast.id}
              className={`toast-box ${
                toast.alertLevel === 'CRITICAL' ? 'toast-red' : 'toast-orange'
              }`}
            >
              <div className="toast-header">
                <span>
                  <Bell size={14} />{' '}
                  {toast.alertLevel === 'CRITICAL'
                    ? 'CẢNH BÁO ĐỎ (CRITICAL)'
                    : 'CẢNH BÁO (WARNING)'}
                </span>
                <button
                  type="button"
                  onClick={() => handleCloseToast(toast.id)}
                >
                  <X size={14} />
                </button>
              </div>

              <p className="toast-msg">
                <b>{toast.sensorCode}</b> ({toast.zoneName}): {toast.message}
              </p>

              <div className="toast-actions">
                <button
                  type="button"
                  onClick={() => handleAcknowledge(toast.id)}
                >
                  <CheckCircle size={13} /> Tiếp nhận
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
