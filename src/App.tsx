import RedAlertToastWidget from './components/RedAlertToastWidget';
import HistoryChart from './components/HistoryChart'
import { useEffect, useMemo, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import type { RootState, AppDispatch } from './store'
import {
  applyLiveUavTelemetry,
  initFlightMonitorData,
  recordLiveFlightPacket,
  restoreFlightMonitorDefaults,
  toggleTelemetryStream,
} from './store/slices/flightMonitorSlice'
import { telemetrySocketClient } from './services/telemetrySocketClient'
import {
  initializeMissionReviewExportData,
  setSelectedMissionId,
} from './store/slices/missionReviewExportSlice'
import { toggleStreaming } from './store/slices/sensorRealtimeSlice'
import { fetchGateways, fetchUAVs, setActiveTab, setSearchQuery } from './store/slices/deviceSlice'
import { fetchAllSensors } from './store/slices/sensorSlice'
import { selectAlertSummaryStats } from './store/slices/alertSlice'
import Login from './components/Login'
import { getSavedRoles, logout, registerUser } from './services/authService'
import { apiRequest } from './services/api'
import { deleteUser as deleteUserApi, getUsers as getUsersApi } from './services/userService'
import { API_BASE_URL } from './config/apiConfig'
import SensorOverviewMap from './components/SensorOverviewMap'
import FlightPathPlanner from './components/FlightPathPlanner'
import ZoneComparisonSync from './components/ZoneComparisonSync'
import ThresholdAlertManagement from './components/ThresholdAlertManagement'
import FlightMonitoringNote from './components/FlightMonitoringNote'
import ExcelExportMissionReview from './components/ExcelExportMissionReview'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js'
import { Bar } from 'react-chartjs-2'
import {
  LayoutDashboard,
  Plane,
  Radio,
  Map,
  ClipboardList,
  Users,
  Settings,
  Bell,
  Search,
  Menu,
  Activity,
  Cpu,
  MapPin,
  Route,
  ChartColumn,
  ShieldAlert,
  FileSpreadsheet,
  LogOut,
} from 'lucide-react'
import DeviceManagement from './components/DeviceManagement'
import SensorAssignment from './components/SensorAssignment'
import SensorRealtimeTable from './components/SensorRealtimeTable'
import SensorMapPopup from './components/SensorMapPopup'
import './App.css'

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Tooltip,
  Legend,
  Filler,
)

const menuItems = [
  { label: 'Tổng quan', icon: LayoutDashboard },
  { label: 'UAV & Gateway', icon: Plane },
  { label: 'Cảm biến & Zone', icon: Cpu },
  { label: 'Cảm biến Realtime', icon: Activity },
  { label: 'Bản đồ & Popup', icon: MapPin },
  { label: 'Lộ trình bay', icon: Route },
  { label: 'So sánh & Đồng bộ UAV', icon: ChartColumn },
  { label: 'Ngưỡng & Cảnh báo', icon: ShieldAlert },
  { label: 'Giám sát & Note Mission', icon: ClipboardList },
  { label: 'Xuất Excel & Review Mission', icon: FileSpreadsheet },
  { label: 'Bản đồ & vị trí', icon: Map },
  { label: 'Quản lý người dùng', icon: Users },
  { label: 'Cài đặt', icon: Settings },
]

const ADMIN_ONLY_MENUS = new Set(['Quản lý người dùng'])
const FARM_ADMIN_MENUS = new Set(['Ngưỡng & Cảnh báo', 'Xuất Excel & Review Mission'])

type UserItem = {
  id: number
  username: string
  name: string
  email: string
  role: string
  status: string
}

type MissionOverviewItem = {
  id: number
  status?: string
}

type DashboardSensorSummary = {
  totalSensors: number
  activeSensors: number
  inactiveSensors: number
  avgBatteryLevel: number | null
  avgTemperature: number | null
  avgHumidity: number | null
  totalTelemetryToday: number
  unreadAlertsCount: number
}

function formatRoleLabel(roles: string[]): string {
  if (roles.includes('ROLE_ADMIN')) return 'Quản trị viên nông trại'
  if (roles.includes('ROLE_OPERATOR')) return 'Vận hành UAV & Thiết bị'
  if (roles.includes('ROLE_FARMER')) return 'Chủ trang trại'
  return 'Nhân sự vận hành'
}


const activityChartOptions = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: {
      display: true,
      position: 'bottom' as const,
    },
  },
  scales: {
    y: {
      beginAtZero: true,
      ticks: {
        precision: 0,
      },
    },
  },
}

function App() {
  const dispatch = useDispatch<AppDispatch>()
  const monitorSessions = useSelector((state: RootState) => state.flightMonitor.sessions)
  const isUavStreaming = useSelector((state: RootState) => state.flightMonitor.isStreaming)
  const isSensorStreaming = useSelector((state: RootState) => state.sensorRealtime.isStreaming)
  const openAlertsCount = useSelector(
    (state: RootState) => state.alert.alerts.filter((a) => a.status === 'OPEN').length,
  )
  const alertSummary = useSelector(selectAlertSummaryStats)
  const deviceUavs = useSelector((state: RootState) => state.device.uavs)
  const deviceGateways = useSelector((state: RootState) => state.device.gateways)
  const sensorNodes = useSelector((state: RootState) => state.sensor.sensors)

  const [isLoggedIn, setIsLoggedIn] = useState(() => Boolean(localStorage.getItem('accessToken')))
  const [username, setUsername] = useState(() => localStorage.getItem('savedUsername') || '')
  const [userRoles, setUserRoles] = useState<string[]>(() => getSavedRoles())
  const [backendOnline, setBackendOnline] = useState<boolean>(true)
  const [missionsOverview, setMissionsOverview] = useState<MissionOverviewItem[]>([])
  const [dashboardSummary, setDashboardSummary] = useState<DashboardSensorSummary | null>(null)

  const isAdminUser = userRoles.includes('ROLE_ADMIN')
  const isFarmManager = isAdminUser || userRoles.includes('ROLE_FARMER')

  const visibleMenuItems = useMemo(
    () =>
      menuItems.filter((item) => {
        if (ADMIN_ONLY_MENUS.has(item.label)) return isAdminUser
        if (FARM_ADMIN_MENUS.has(item.label)) return isFarmManager
        return true
      }),
    [isAdminUser, isFarmManager],
  )

  const [activePage, setActivePage] = useState(() => {
    const saved = sessionStorage.getItem('smartfarm_active_page')
    const normalized = saved === 'Quản lý UAV' ? 'UAV & Gateway' : saved
    return normalized && menuItems.some((m) => m.label === normalized) ? normalized : 'Tổng quan'
  })

  useEffect(() => {
    if (!visibleMenuItems.some((m) => m.label === activePage)) {
      setActivePage('Tổng quan')
    }
  }, [visibleMenuItems, activePage])

  useEffect(() => {
    sessionStorage.setItem('smartfarm_active_page', activePage)
  }, [activePage])
  const [globalSearch, setGlobalSearch] = useState('')
  const [users, setUsers] = useState<UserItem[]>([])
  const [userSearch, setUserSearch] = useState('')

  useEffect(() => {
    let cancelled = false
    const checkHealth = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/health`, { signal: AbortSignal.timeout(3000) })
        if (!cancelled) setBackendOnline(res.ok)
      } catch {
        if (!cancelled) setBackendOnline(false)
      }
    }
    checkHealth()
    const timer = window.setInterval(checkHealth, 15000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (!isLoggedIn) return
    dispatch(initFlightMonitorData())
    dispatch(fetchUAVs())
    dispatch(fetchGateways())
    dispatch(fetchAllSensors())
    apiRequest<MissionOverviewItem[]>('/missions')
      .then((res) => {
        if (Array.isArray(res.data)) setMissionsOverview(res.data)
      })
      .catch(() => setMissionsOverview([]))
    apiRequest<DashboardSensorSummary>('/sensor-data/dashboard/summary')
      .then((res) => {
        if (res.data) setDashboardSummary(res.data)
      })
      .catch(() => setDashboardSummary(null))
    telemetrySocketClient.connect()
    const unsubTelemetry = telemetrySocketClient.subscribeTelemetry((data) => {
      dispatch(applyLiveUavTelemetry(data))
    })
    const unsubSensorPkt = telemetrySocketClient.subscribeSensorPacket((pkt) => {
      dispatch(recordLiveFlightPacket(pkt))
    })
    if (isAdminUser) {
      getUsersApi()
        .then((apiUsers) => {
          setUsers(
            apiUsers.map((u) => ({
              id: u.id,
              username: u.username,
              name: u.fullName || u.username,
              email: u.email,
              role: formatRoleLabel(u.roles || []),
              status: u.active !== false ? 'Hoạt động' : 'Tạm khóa',
            })),
          )
        })
        .catch(() => setUsers([]))
    } else {
      setUsers([])
    }
    return () => {
      unsubTelemetry()
      unsubSensorPkt()
    }
  }, [dispatch, isLoggedIn, isAdminUser])

  const uavList = useMemo(() => {
    const fromDevices = deviceUavs.map((u) => {
      const isOnline = typeof u.isConnected === 'boolean' ? u.isConnected : u.status !== 'OFFLINE'
      return {
        id: u.id,
        name: u.name,
        model: u.model,
        battery: Math.round(u.battery),
        signal: Math.round(u.signal),
        online: isOnline,
        status: !isOnline
          ? 'Ngoại tuyến'
          : u.battery <= 25
            ? 'Pin thấp'
            : u.status === 'ACTIVE'
              ? 'Đang hoạt động'
              : 'Chờ nhiệm vụ',
        location: u.location,
      }
    })

    const seen = new Set(fromDevices.map((u) => u.id))
    const sessionExtras = monitorSessions
      .filter((s) => !seen.has(s.uavId))
      .map((s) => {
        const battery = Math.round(s.batteryPercent)
        return {
          id: s.uavId,
          name: s.uavName,
          model: s.uavModel,
          battery,
          signal: s.signalStrength,
          online: s.status !== 'COLLECTION_ERROR',
          status:
            battery <= 25
              ? 'Pin thấp'
              : s.status === 'FLYING' || s.status === 'RETURNING'
                ? 'Đang hoạt động'
                : 'Chờ nhiệm vụ',
          location: s.zoneName.split(' - ')[0] || s.zoneName,
        }
      })

    return [...fromDevices, ...sessionExtras]
  }, [monitorSessions, deviceUavs])

  const totalUavs = uavList.length
  const activeUavs = uavList.filter((uav) => uav.status === 'Đang hoạt động').length
  const onlineUavs = uavList.filter((uav) => uav.online).length
  const lowBatteryUavs = uavList.filter((uav) => uav.battery <= 25).length
  const averageBattery =
    totalUavs > 0
      ? Math.round(uavList.reduce((sum, uav) => sum + uav.battery, 0) / totalUavs)
      : 0

  const totalSensors = sensorNodes.length > 0 ? sensorNodes.length : (dashboardSummary?.totalSensors ?? 0)
  const activeSensors =
    sensorNodes.length > 0
      ? sensorNodes.filter((s) => s.status === 'ACTIVE').length
      : (dashboardSummary?.activeSensors ?? 0)
  const maintenanceSensors = sensorNodes.filter((s) => s.status === 'MAINTENANCE').length
  const inactiveSensors =
    sensorNodes.length > 0
      ? sensorNodes.filter((s) => s.status === 'INACTIVE' || s.status === 'ERROR').length
      : (dashboardSummary?.inactiveSensors ?? 0)

  const totalGateways = deviceGateways.length
  const onlineGateways = deviceGateways.filter((g) => g.status === 'ONLINE').length
  const offlineGateways = totalGateways - onlineGateways

  const missionSource =
    missionsOverview.length > 0
      ? missionsOverview.map((m) => String(m.status ?? 'CREATED').toUpperCase())
      : monitorSessions.map((s) => String(s.status ?? 'STANDBY').toUpperCase())
  const missionTotal = missionSource.length
  const missionFlying = missionSource.filter((s) =>
    ['FLYING', 'IN_PROGRESS', 'RETURNING'].includes(s),
  ).length
  const missionCompleted = missionSource.filter((s) => s === 'COMPLETED').length
  const missionIssues = missionSource.filter((s) =>
    ['ABORTED', 'EXPIRED', 'CANCELLED', 'FAILED', 'COLLECTION_ERROR'].includes(s),
  ).length
  const missionPending = Math.max(0, missionTotal - missionFlying - missionCompleted - missionIssues)

  const totalAllDevices = totalUavs + totalSensors + totalGateways
  const onlineAllDevices = onlineUavs + activeSensors + onlineGateways

  const stats = [
    {
      label: 'Đội bay UAV',
      value: `${onlineUavs}/${totalUavs}`,
      note: `Trực tuyến · Pin TB ${averageBattery}% · ${activeUavs} đang bay`,
      icon: Plane,
    },
    {
      label: 'Cảm biến & Gateway',
      value: `${activeSensors}/${totalSensors}`,
      note: `Cảm biến hoạt động · Gateway: ${onlineGateways}/${totalGateways} trực tuyến`,
      icon: Cpu,
    },
    {
      label: 'Cảnh báo hệ thống',
      value: String(alertSummary.openCount),
      note: `${alertSummary.criticalOpenCount} nguy cấp · ${alertSummary.resolvedCount} đã xử lý`,
      icon: ShieldAlert,
    },
    {
      label: 'Nhiệm vụ UAV',
      value: String(missionTotal),
      note: `${missionFlying} đang bay · ${missionCompleted} xong · ${missionIssues} sự cố`,
      icon: ClipboardList,
    },
  ]

  const activityChartData = {
    labels: ['UAV', 'Nút cảm biến', 'Gateway'],
    datasets: [
      {
        label: 'Trực tuyến / Hoạt động',
        data: [onlineUavs, activeSensors, onlineGateways],
        backgroundColor: ['#22c55e', '#22c55e', '#22c55e'],
        borderRadius: 8,
        borderWidth: 0,
      },
      {
        label: 'Ngoại tuyến / Ngừng / Bảo trì',
        data: [totalUavs - onlineUavs, inactiveSensors + maintenanceSensors, offlineGateways],
        backgroundColor: ['#ef4444', '#ef4444', '#ef4444'],
        borderRadius: 8,
        borderWidth: 0,
      },
    ],
  }

  const filteredUsers = users.filter((user) =>
    `${user.name} ${user.email} ${user.role}`
      .toLowerCase()
      .includes(userSearch.trim().toLowerCase()),
)

  const [showAddUserForm, setShowAddUserForm] = useState(false)

  const [newUser, setNewUser] = useState({
    username: '',
    name: '',
    email: '',
    password: '',
    role: 'ROLE_OPERATOR',
  })

  if (!isLoggedIn) {
    return (
      <Login
        onLogin={(name, roles) => {
          setUsername(name)
          setUserRoles(roles)
          setIsLoggedIn(true)
        }}
      />
    )
  }

  return (
    <div className="app-shell">
      {/* Sidebar */}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">
            <Plane size={23} />
          </div>
          <div>
            <h2>UAV Control</h2>
            <span>MANAGEMENT SYSTEM</span>
          </div>
        </div>

        <p className="menu-heading">MENU CHÍNH</p>

        <nav className="sidebar-nav">
          {visibleMenuItems.map((item) => {
            const Icon = item.icon

            return (
              <button
                type="button"
                key={item.label}
                className={
                  activePage === item.label
                    ? 'nav-item active'
                    : 'nav-item'
                }
                onClick={() => setActivePage(item.label)}
              >
                <Icon size={19} />
                <span>{item.label}</span>
              </button>
            )
          })}
        </nav>

        <div className="sidebar-bottom">
          <div
            className="connection-dot"
            style={{ background: backendOnline ? '#22c55e' : '#ef4444' }}
          />
          <div>
            <strong>{backendOnline ? 'Máy chủ trực tuyến' : 'Mất kết nối máy chủ'}</strong>
            <span>{backendOnline ? 'Kết nối API sẵn sàng' : 'Không phản hồi từ Backend'}</span>
          </div>
        </div>
      </aside>

      {/* Nội dung chính */}
      <main className="main-area">
        {/* Header */}
        <header className="topbar">
          <div className="page-heading">
            <button
              type="button"
              className="mobile-menu"
              aria-label="Mở menu"
              onClick={() => setActivePage('Tổng quan')}
            >
              <Menu size={21} />
            </button>

            <div>
              <h1>
                {activePage === 'Tổng quan'
                  ? 'Tổng quan hệ thống'
                  : activePage}
              </h1>
              <p>
                {activePage === 'Tổng quan'
                  ? 'Xin chào! Đây là tình trạng hệ thống UAV hôm nay.'
                  : `Quản lý và theo dõi ${activePage.toLowerCase()}.`}
              </p>
            </div>
          </div>

          <div className="topbar-actions">
            <label className="search-box">
              <Search size={18} />
              <input
                type="search"
                value={globalSearch}
                onChange={(e) => {
                  const val = e.target.value
                  setGlobalSearch(val)
                  if (activePage === 'UAV & Gateway') dispatch(setSearchQuery(val))
                  if (activePage === 'Quản lý người dùng') setUserSearch(val)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && globalSearch.trim()) {
                    const q = globalSearch.trim().toLowerCase()
                    const matchedMenu = menuItems.find((m) =>
                      m.label.toLowerCase().includes(q),
                    )
                    if (matchedMenu) {
                      setActivePage(matchedMenu.label)
                    } else if (uavList.some((u) => `${u.id} ${u.name}`.toLowerCase().includes(q))) {
                      setActivePage('UAV & Gateway')
                      dispatch(setActiveTab('uav'))
                      dispatch(setSearchQuery(globalSearch.trim()))
                    }
                  }
                }}
                placeholder="Tìm trang hoặc mã UAV (Enter)..."
              />
            </label>

            <button
              type="button"
              className="icon-button"
              aria-label="Thông báo"
              onClick={() => setActivePage('Ngưỡng & Cảnh báo')}
              title="Mở trang Ngưỡng & Cảnh báo"
            >
              <Bell size={18} />
              {openAlertsCount > 0 && (
                <span className="notification-badge">
                  {openAlertsCount > 9 ? '9+' : openAlertsCount}
                </span>
              )}
            </button>

            <div className="user-profile">
              <div className="avatar">
                {(username || 'AD').slice(0, 2).toUpperCase()}
              </div>
              <div className="user-info">
                <strong>
                  {username.toLowerCase() === 'admin' || !username
                    ? 'Administrator'
                    : username}
                </strong>
                <span>{formatRoleLabel(userRoles)}</span>
              </div>

              <button
                type="button"
                className="logout-button"
                onClick={() => {
                  logout()
                  setIsLoggedIn(false)
                  setUsername('')
                  setUserRoles([])
                  setActivePage('Tổng quan')
                  dispatch(setSearchQuery(''))
                }}
              >
                <LogOut size={15} />
                <span>Đăng xuất</span>
              </button>
            </div>
          </div>
        </header>

        {/* Nội dung các trang */}
        <section className="dashboard-content">
          {activePage === 'Tổng quan' ? (
            <>
              {/* Banner */}
              <div className="welcome-banner">
                <div>
                  <span className="eyebrow">
                    SMART FARM &amp; UAV PLATFORM
                  </span>
                  <h2>Trung tâm giám sát Nông trại &amp; UAV</h2>
                  <p>
                    Theo dõi thiết bị cảm biến, gateway, cảnh báo và nhiệm vụ UAV
                    tại một nơi.
                  </p>
                </div>
                <div className="banner-icon">
                  <Radio size={58} strokeWidth={1.3} />
                </div>
              </div>

              {/* Thống kê */}
              <div className="section-title">
                <div>
                  <h2>Tổng quan hoạt động</h2>
                  <p>Thống kê thiết bị, cảnh báo và nhiệm vụ UAV (F04)</p>
                </div>
                <span className={`date-label ${backendOnline ? '' : 'offline'}`}>
                  {backendOnline ? 'Dữ liệu trực tiếp' : 'Mất kết nối Backend'}
                </span>
              </div>
              <RedAlertToastWidget
                canTestAlert={isAdminUser}
                onNavigateAlertsPage={() => setActivePage('Ngưỡng & Cảnh báo')}
              />
              <div className="stats-grid">
                {stats.map((stat) => {
                  const Icon = stat.icon

                  return (
                    <article className="stat-card" key={stat.label}>
                      <div className="stat-card-top">
                        <span>{stat.label}</span>
                        <div className="stat-icon">
                          <Icon size={21} />
                        </div>
                      </div>
                      <strong className="stat-value">
                        {stat.value}
                      </strong>
                      <p>{stat.note}</p>
                    </article>
                  )
                })}
              </div>

              {/* Biểu đồ và trạng thái kết nối */}
              <div className="content-grid">
                <section className="panel activity-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Hoạt động thiết bị</h2>
                      <p>Tình trạng trực tuyến của UAV, cảm biến và gateway</p>
                    </div>
                    <span className="status-pill">
                      <span />
                      Đang giám sát
                    </span>
                  </div>

                  <div className="activity-placeholder">
                    <div className="chart-summary">
                      <div>
                        <span>Tổng thiết bị trực tuyến</span>
                        <strong>{onlineAllDevices} / {totalAllDevices} thiết bị</strong>
                      </div>
                      <span className="chart-live-label">
                        Đồng bộ từ Backend
                      </span>
                    </div>

                    <div className="activity-chart">
                      <Bar
                        data={activityChartData}
                        options={activityChartOptions}
                      />
                    </div>
                  </div>
                </section>

                <section className="panel quick-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Trạng thái thiết bị &amp; nhiệm vụ</h2>
                      <p>Tổng hợp theo thời gian thực</p>
                    </div>
                  </div>

                  <div className="connection-row">
                    <div className="connection-symbol">
                      <Cpu size={19} />
                    </div>
                    <div className="connection-text">
                      <strong>Cảm biến hoạt động</strong>
                      <span>{inactiveSensors} ngừng · {maintenanceSensors} bảo trì</span>
                    </div>
                    <strong className="connection-number">{activeSensors}/{totalSensors}</strong>
                  </div>

                  <div className="connection-row">
                    <div className="connection-symbol purple">
                      <Plane size={19} />
                    </div>
                    <div className="connection-text">
                      <strong>UAV &amp; Gateway trực tuyến</strong>
                      <span>{activeUavs} UAV đang bay · {lowBatteryUavs} pin thấp</span>
                    </div>
                    <strong className="connection-number">
                      {onlineUavs + onlineGateways}/{totalUavs + totalGateways}
                    </strong>
                  </div>

                  <div className="connection-row">
                    <div className="connection-symbol orange">
                      <ShieldAlert size={19} />
                    </div>
                    <div className="connection-text">
                      <strong>Cảnh báo đang mở</strong>
                      <span>{alertSummary.unreadCount} chưa đọc · {alertSummary.acknowledgedCount} đã tiếp nhận</span>
                    </div>
                    <strong className="connection-number">{alertSummary.openCount}</strong>
                  </div>

                  <div className="connection-row">
                    <div className="connection-symbol green">
                      <ClipboardList size={19} />
                    </div>
                    <div className="connection-text">
                      <strong>Nhiệm vụ UAV</strong>
                      <span>{missionPending} chờ bay · {missionCompleted} xong · {missionIssues} sự cố</span>
                    </div>
                    <strong className="connection-number">{missionTotal}</strong>
                  </div>
                </section>
              </div>
               <HistoryChart />
            </>
          ) : activePage === 'UAV & Gateway' ? (
            <DeviceManagement />
          ) : activePage === 'Cảm biến & Zone' ? (
            <SensorAssignment />
          ) : activePage === 'Cảm biến Realtime' ? (
            <SensorRealtimeTable onViewOnMap={() => setActivePage('Bản đồ & Popup')} />
          ) : activePage === 'Bản đồ & Popup' ? (
            <SensorMapPopup />
          ) : activePage === 'Lộ trình bay' ? (
            <FlightPathPlanner />
          ) : activePage === 'So sánh & Đồng bộ UAV' ? (
            <ZoneComparisonSync />
          ) : activePage === 'Ngưỡng & Cảnh báo' ? (
            <ThresholdAlertManagement />
          ) : activePage === 'Giám sát & Note Mission' ? (
            <FlightMonitoringNote
              onNavigateExportReview={async (targetUavId) => {
                const res = await dispatch(initializeMissionReviewExportData()).unwrap()
                const found = res.reviews.find((r) => r.uavId === targetUavId)
                if (found) {
                  dispatch(setSelectedMissionId(found.missionId))
                }
                setActivePage('Xuất Excel & Review Mission')
              }}
            />
          ) : activePage === 'Xuất Excel & Review Mission' ? (
            <ExcelExportMissionReview />
          ) : activePage === 'Bản đồ & vị trí' ? (
            <SensorOverviewMap />
          ) : activePage === 'Quản lý người dùng' ? (
  <div className="uav-page">
    <div className="section-title">
      <div>
        <h2>Danh sách người dùng</h2>
        <p>Quản lý tài khoản và quyền truy cập hệ thống</p>
      </div>
      <span className="date-label">
        {users.length} người dùng
      </span>
    </div>
    <button
      type="button"
      className="back-button"
      onClick={() => {
        setNewUser({ username: '', name: '', email: '', password: '', role: 'ROLE_OPERATOR' })
        setShowAddUserForm(true)
      }}
    >
      + Thêm người dùng
    </button>

{showAddUserForm && (
  <div className="panel add-user-panel">
    <div className="add-user-heading">
      <div>
        <h3>Thêm người dùng mới</h3>
        <p>Nhập thông tin tài khoản cần thêm vào hệ thống.</p>
      </div>

      <button
        type="button"
        className="back-button"
        onClick={() => setShowAddUserForm(false)}
      >
        Đóng
      </button>
    </div>

    <form
      className="add-user-form"
      onSubmit={async (event) => {
        event.preventDefault()

        const uname = newUser.username.trim()
        const name = newUser.name.trim()
        const email = newUser.email.trim()
        const password = newUser.password

        if (!uname || !name || !email || !password) {
          window.alert('Vui lòng nhập đầy đủ tên đăng nhập, họ tên, email và mật khẩu.')
          return
        }

        try {
          await registerUser({
            username: uname,
            fullName: name,
            email,
            password,
            role: newUser.role,
          })
          const apiUsers = await getUsersApi()
          setUsers(
            apiUsers.map((u) => ({
              id: u.id,
              username: u.username,
              name: u.fullName || u.username,
              email: u.email,
              role: formatRoleLabel(u.roles || []),
              status: u.active !== false ? 'Hoạt động' : 'Tạm khóa',
            })),
          )
          setUserSearch('')
          setNewUser({ username: '', name: '', email: '', password: '', role: 'ROLE_OPERATOR' })
          setShowAddUserForm(false)
        } catch (err) {
          window.alert(err instanceof Error ? err.message : 'Không thể tạo người dùng mới.')
        }
      }}
    >
      <div className="form-field">
        <label htmlFor="new-user-username">Tên đăng nhập</label>
        <input
          id="new-user-username"
          type="text"
          value={newUser.username}
          onChange={(event) =>
            setNewUser((current) => ({
              ...current,
              username: event.target.value,
            }))
          }
          placeholder="vd: operator02"
          required
        />
      </div>

      <div className="form-field">
        <label htmlFor="new-user-name">Họ và tên</label>
        <input
          id="new-user-name"
          type="text"
          value={newUser.name}
          onChange={(event) =>
            setNewUser((current) => ({
              ...current,
              name: event.target.value,
            }))
          }
          placeholder="Nhập họ và tên"
          required
        />
      </div>

      <div className="form-field">
        <label htmlFor="new-user-email">Email</label>
        <input
          id="new-user-email"
          type="email"
          value={newUser.email}
          onChange={(event) =>
            setNewUser((current) => ({
              ...current,
              email: event.target.value,
            }))
          }
          placeholder="example@email.com"
          required
        />
      </div>

      <div className="form-field">
        <label htmlFor="new-user-password">Mật khẩu khởi tạo</label>
        <input
          id="new-user-password"
          type="password"
          value={newUser.password}
          onChange={(event) =>
            setNewUser((current) => ({
              ...current,
              password: event.target.value,
            }))
          }
          placeholder="Tối thiểu 6 ký tự"
          minLength={6}
          required
        />
      </div>

      <div className="form-field">
        <label htmlFor="new-user-role">Vai trò</label>
        <select
          id="new-user-role"
          value={newUser.role}
          onChange={(event) =>
            setNewUser((current) => ({
              ...current,
              role: event.target.value,
            }))
          }
        >
          <option value="ROLE_OPERATOR">Vận hành UAV &amp; Thiết bị (Operator)</option>
          <option value="ROLE_FARMER">Chủ trang trại (Farm Manager)</option>
        </select>
      </div>

      <div className="add-user-actions">
        <button
          type="button"
          className="back-button"
          onClick={() => setShowAddUserForm(false)}
        >
          Hủy
        </button>

        <button type="submit" className="save-user-button">
          Lưu người dùng
        </button>
      </div>
    </form>
  </div>
)}
    <div className="panel uav-table-panel">
      <div className="uav-toolbar">
        <h3>Tài khoản hệ thống</h3>
        <input
          type="search"
          value={userSearch}
          onChange={(event) => setUserSearch(event.target.value)}
          placeholder="Tìm theo tên, email hoặc vai trò..."
          aria-label="Tìm kiếm người dùng"
        />
      </div>

      <div className="uav-table-scroll">
        <table className="uav-table">
          <thead>
            <tr>
              <th>Họ và tên</th>
              <th>Email</th>
              <th>Vai trò</th>
              <th>Trạng thái</th>
              <th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {filteredUsers.map((user) => (
              <tr key={user.id}>
                <td><strong>{user.name}</strong></td>
                <td>{user.email}</td>
                <td>{user.role}</td>
                <td>
                  <span
                    className={
                      user.status === 'Hoạt động'
                        ? 'uav-status status-active'
                        : 'uav-status status-warning'
                    }
                  >
                    {user.status}
                  </span>
                </td>
                <td>
                  <button
                    type="button"
                    className="logout-button"
                    onClick={async () => {
                      if (
                        window.confirm(
                          `Bạn có chắc muốn xóa ${user.name}?`,
                        )
                      ) {
                        try {
                          await deleteUserApi(user.id)
                          setUsers((current) =>
                            current.filter((item) => item.id !== user.id),
                          )
                        } catch (err) {
                          window.alert(err instanceof Error ? err.message : 'Không thể xóa người dùng.')
                        }
                      }
                    }}
                  >
                    Xóa
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {filteredUsers.length === 0 && (
          <p className="uav-empty">
            Không tìm thấy người dùng phù hợp.
          </p>
        )}
      </div>
    </div>
  </div>
) : (
  <div className="uav-page">
    <div className="section-title">
      <div>
        <h2>Cấu hình &amp; Thông tin Hệ thống</h2>
        <p>Trạng thái kết nối dịch vụ Backend, MQTT Broker và điều khiển luồng dữ liệu thời gian thực</p>
      </div>
      <span className="date-label">Phiên bản v2.0</span>
    </div>

    <div className="panel uav-table-panel" style={{ marginBottom: 20 }}>
      <div className="uav-toolbar">
        <h3>Thông số Kết nối Hệ thống</h3>
      </div>
      <div className="uav-table-scroll">
        <table className="uav-table">
          <thead>
            <tr>
              <th>Phân hệ</th>
              <th>Địa chỉ / Cấu hình</th>
              <th>Trạng thái</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>Backend REST API</strong></td>
              <td><code>http://localhost:8080/api/v1</code></td>
              <td><span className="uav-status status-active">Trực tuyến</span></td>
            </tr>
            <tr>
              <td><strong>MQTT Cloud Broker</strong></td>
              <td><code>tcp://broker.hivemq.com:1883</code> (QoS 1)</td>
              <td><span className="uav-status status-active">Sẵn sàng</span></td>
            </tr>
            <tr>
              <td><strong>Luồng Telemetry Đội bay UAV</strong></td>
              <td>Nội suy 3D LERP (Chu kỳ 2 giây/nhịp)</td>
              <td>
                <span className={`uav-status ${isUavStreaming ? 'status-active' : 'status-idle'}`}>
                  {isUavStreaming ? 'Đang phát' : 'Tạm dừng'}
                </span>
              </td>
            </tr>
            <tr>
              <td><strong>Luồng Cảm biến Mặt đất</strong></td>
              <td>Trang trại Công nghệ cao Đà Lạt (11.94°N, 108.45°E)</td>
              <td>
                <span className={`uav-status ${isSensorStreaming ? 'status-active' : 'status-idle'}`}>
                  {isSensorStreaming ? 'Đang phát' : 'Tạm dừng'}
                </span>
              </td>
            </tr>
            <tr>
              <td><strong>Tài khoản phiên hiện tại</strong></td>
              <td>{username || 'admin'}</td>
              <td><span className="uav-status status-active">Đã xác thực JWT</span></td>
            </tr>
          </tbody>
        </table>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
        <button
          type="button"
          className="back-button"
          onClick={() => dispatch(toggleTelemetryStream())}
        >
          {isUavStreaming ? 'Tạm dừng luồng UAV' : 'Bật luồng UAV'}
        </button>
        <button
          type="button"
          className="back-button"
          onClick={() => dispatch(toggleStreaming())}
        >
          {isSensorStreaming ? 'Tạm dừng luồng Cảm biến' : 'Bật luồng Cảm biến'}
        </button>
        <button
          type="button"
          className="back-button"
          onClick={() => dispatch(restoreFlightMonitorDefaults())}
        >
          Khôi phục dữ liệu đội bay mặc định
        </button>
        <button
          type="button"
          className="back-button"
          onClick={() => setActivePage('Tổng quan')}
        >
          Quay lại Tổng quan
        </button>
      </div>
    </div>
  </div>
)}

        </section>

        {/* Footer */}
        <footer className="dashboard-footer">
          UAV Control System <span>•</span> Admin &amp; Operator Dashboard
        </footer>
      </main>
    </div>
  )
}

export default App
