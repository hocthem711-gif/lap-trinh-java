import { LayersControl, TileLayer } from 'react-leaflet';

/**
 * Bộ lớp bản đồ nền dùng chung cho các màn hình Leaflet (Esri Street mặc định + Esri Satellite).
 * Đặt nút chọn lớp ở topleft để không bị hộp chú thích góc trên phải che khuất.
 */
export default function SmartMapTileLayers() {
  return (
    <LayersControl position="topleft">
      <LayersControl.BaseLayer checked name="Bản đồ đường (Esri)">
        <TileLayer
          attribution="Tiles &copy; Esri"
          url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}"
          maxZoom={19}
        />
      </LayersControl.BaseLayer>

      <LayersControl.BaseLayer name="Ảnh vệ tinh (Esri)">
        <TileLayer
          attribution="Tiles &copy; Esri"
          url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
          maxZoom={19}
        />
      </LayersControl.BaseLayer>
    </LayersControl>
  );
}
