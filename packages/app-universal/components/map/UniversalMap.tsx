import React, { useEffect, useRef, useState, useMemo } from 'react';
import { View, Platform, Text, TouchableOpacity, Linking } from 'react-native';
import { GeoPoint } from '@plataforma/shared';
import { routingService, StreetRouteResult } from '../../services/routingService';
import { DEFAULT_CITY_CENTER } from '../../services/geocodingService';

let NativeWebView: any = null;
if (Platform.OS !== 'web') {
  try {
    NativeWebView = require('react-native-webview').WebView;
  } catch (err) {
    console.warn('No se pudo cargar react-native-webview:', err);
  }
}

export interface NearbyCourierMarker {
  id: string;
  latitude: number;
  longitude: number;
  vehicleType?: string;
  bearing?: number;
  name?: string;
}

export interface OrderMarker {
  id: string;
  latitude: number;
  longitude: number;
  price?: number;
  serviceType?: string;
  label?: string;
}

interface UniversalMapProps {
  center?: GeoPoint;
  zoom?: number;
  origin?: GeoPoint | null;
  destination?: GeoPoint | null;
  intermediateStops?: GeoPoint[];
  routeCoordinates?: [number, number][];
  courierLocation?: { latitude: number; longitude: number; bearing?: number } | null;
  userLocation?: GeoPoint | null;
  nearbyCouriers?: NearbyCourierMarker[];
  orderMarkers?: OrderMarker[];
  isSearching?: boolean;
  darkMode?: boolean;
  /**
   * Activa la vista de navegación 3D estilo Uber/Waze (cámara inclinada con flecha mirando al frente).
   */
  navigationMode?: boolean;
  selectedOrderId?: string | null;
  onOrderMarkerPress?: (orderId: string) => void;
  onMapClick?: (point: GeoPoint) => void;
  onRouteCalculated?: (coords: [number, number][]) => void;
  className?: string;
}

const OPENFREEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

const buildOsmRasterStyle = () => ({
  version: 8,
  sources: {
    'osm-raster-tiles': {
      type: 'raster',
      tiles: [
        'https://a.tile.openstreetmap.org/{z}/{x}/{y}.png',
        'https://b.tile.openstreetmap.org/{z}/{x}/{y}.png',
        'https://c.tile.openstreetmap.org/{z}/{x}/{y}.png',
      ],
      tileSize: 256,
      attribution: '© OpenStreetMap contributors',
    },
  },
  layers: [
    {
      id: 'osm-tiles-layer',
      type: 'raster',
      source: 'osm-raster-tiles',
      minzoom: 0,
      maxzoom: 19,
    },
  ],
});

/**
 * Construye el HTML con MapLibre GL JS para WebView móvil:
 * - Tiles vectoriales gratuitos OpenFreeMap (sin API key, $0) con edificios 3D y etiquetas rotables.
 * - Fallback automático a OSM raster dentro de MapLibre si falla la carga vectorial.
 * - Modo navegación 3D (pitch: 60°, bearing dinámico por GPS, flecha estilo Waze/Uber).
 */
function buildNativeMapLibreHtml(initial: {
  center: GeoPoint;
  zoom: number;
  darkMode: boolean;
  navigationMode: boolean;
  origin?: GeoPoint | null;
  destination?: GeoPoint | null;
  intermediateStops?: GeoPoint[];
  routeCoordinates?: [number, number][];
  courierLocation?: { latitude: number; longitude: number; bearing?: number } | null;
  userLocation?: GeoPoint | null;
  nearbyCouriers?: NearbyCourierMarker[];
  orderMarkers?: OrderMarker[];
  selectedOrderId?: string | null;
  isSearching?: boolean;
}) {
  const initialJson = JSON.stringify(initial);
  const fallbackRasterJson = JSON.stringify(buildOsmRasterStyle());

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css" />
  <script src="https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js"></script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body, #map {
      width: 100%;
      height: 100%;
      background: #f1f5f9;
      overflow: hidden;
      -webkit-tap-highlight-color: transparent;
    }
    .maplibregl-ctrl-attrib, .maplibregl-ctrl-logo {
      display: none !important;
    }
    .dark-map-mode .maplibregl-canvas {
      filter: invert(90%) hue-rotate(180deg) brightness(86%) contrast(112%) !important;
    }
    .user-gps-container {
      position: relative;
      width: 32px;
      height: 32px;
      display: flex;
      align-items: center;
      justify-content: center;
      pointer-events: none;
    }
    .user-gps-pulse {
      position: absolute;
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: rgba(2, 132, 199, 0.35);
      animation: user-gps-grow 2s ease-out infinite;
    }
    .user-gps-dot {
      position: relative;
      width: 16px;
      height: 16px;
      background: #0284c7;
      border: 2.5px solid #ffffff;
      border-radius: 50%;
      box-shadow: 0 0 10px rgba(2, 132, 199, 0.8);
    }
    @keyframes user-gps-grow {
      0% { transform: scale(0.4); opacity: 1; }
      100% { transform: scale(2.2); opacity: 0; }
    }
    .nav-arrow-wrap {
      position: relative;
      width: 48px;
      height: 48px;
      display: flex;
      align-items: center;
      justify-content: center;
      pointer-events: none;
    }
    .nav-arrow-halo {
      position: absolute;
      width: 44px;
      height: 44px;
      border-radius: 50%;
      background: radial-gradient(circle, rgba(255, 107, 0, 0.38) 0%, rgba(255, 107, 0, 0) 70%);
      animation: nav-halo 1.8s ease-out infinite;
    }
    @keyframes nav-halo {
      0% { transform: scale(0.8); opacity: 0.9; }
      100% { transform: scale(1.6); opacity: 0; }
    }
    .radar-container {
      position: relative;
      width: 140px;
      height: 140px;
      display: flex;
      align-items: center;
      justify-content: center;
      pointer-events: none;
    }
    .radar-ring {
      position: absolute;
      width: 140px;
      height: 140px;
      border-radius: 50%;
      pointer-events: none;
    }
    .radar-ring-1 {
      border: 2.5px solid rgba(255, 107, 0, 0.85);
      background: radial-gradient(circle, rgba(255, 107, 0, 0.28) 0%, rgba(255, 107, 0, 0) 70%);
      animation: radar-ripple 2.4s cubic-bezier(0.2, 0.8, 0.4, 1) infinite;
    }
    .radar-ring-2 {
      border: 2px solid rgba(255, 107, 0, 0.65);
      animation: radar-ripple 2.4s cubic-bezier(0.2, 0.8, 0.4, 1) infinite;
      animation-delay: 0.8s;
    }
    .radar-ring-3 {
      border: 1.5px solid rgba(255, 107, 0, 0.45);
      animation: radar-ripple 2.4s cubic-bezier(0.2, 0.8, 0.4, 1) infinite;
      animation-delay: 1.6s;
    }
    .radar-core {
      position: relative;
      width: 34px;
      height: 34px;
      border-radius: 50%;
      background: #FF6B00;
      border: 3px solid #FFFFFF;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 4px 15px rgba(255, 107, 0, 0.7);
      font-size: 16px;
    }
    @keyframes radar-ripple {
      0% { transform: scale(0.25); opacity: 1; }
      100% { transform: scale(1.6); opacity: 0; }
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    var map = null;
    var styleReady = false;
    var usedFallbackStyle = false;
    var markers = {};
    var lastData = ${initialJson};
    var fallbackRasterStyle = ${fallbackRasterJson};
    var userInteracting = false;
    var userInteractResetTimer = null;
    var lastFittedRouteKey = '';
    var lastCenterKey = '';

    function createNavArrowSvg(rotationDeg) {
      return '<div class="nav-arrow-wrap">' +
        '<div class="nav-arrow-halo"></div>' +
        '<svg width="38" height="38" viewBox="0 0 40 40" style="transform: rotate(' + rotationDeg + 'deg); filter: drop-shadow(0 4px 8px rgba(0,0,0,0.45)); transition: transform 0.35s ease-out;">' +
          '<circle cx="20" cy="20" r="17" fill="#0F172A" stroke="#FFFFFF" stroke-width="3"/>' +
          '<path d="M20 7 L30 29 L20 24 L10 29 Z" fill="#FF6B00" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/>' +
        '</svg>' +
      '</div>';
    }

    function setMarker(key, lngLat, html, pitchAlignment) {
      if (!map) return;
      if (!lngLat || !Number.isFinite(lngLat[0]) || !Number.isFinite(lngLat[1])) {
        if (markers[key]) {
          markers[key].remove();
          delete markers[key];
        }
        return;
      }
      if (markers[key]) {
        var el = markers[key].getElement();
        if (el) {
          el.style.transition = 'transform 1.1s cubic-bezier(0.25, 0.1, 0.25, 1)';
          if (el.innerHTML !== html) {
            el.innerHTML = html;
          }
        }
        markers[key].setLngLat(lngLat);
      } else {
        var el = document.createElement('div');
        el.innerHTML = html;
        el.style.transition = 'transform 1.1s cubic-bezier(0.25, 0.1, 0.25, 1)';
        markers[key] = new maplibregl.Marker({
          element: el,
          pitchAlignment: pitchAlignment || 'viewport',
          rotationAlignment: pitchAlignment === 'map' ? 'map' : 'viewport'
        }).setLngLat(lngLat).addTo(map);
      }
    }

    function updateRouteLayer(data) {
      if (!map || !styleReady) return;

      var coords = (data.routeCoordinates && data.routeCoordinates.length > 1)
        ? data.routeCoordinates
        : (data.origin && data.destination)
        ? [[data.origin.longitude, data.origin.latitude], [data.destination.longitude, data.destination.latitude]]
        : [];

      if (coords.length > 1) {
        var geojson = {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: coords }
        };

        try {
          if (map.getSource('domy-route')) {
            map.getSource('domy-route').setData(geojson);
          } else {
            map.addSource('domy-route', { type: 'geojson', data: geojson });
            map.addLayer({
              id: 'domy-route-casing',
              type: 'line',
              source: 'domy-route',
              layout: { 'line-join': 'round', 'line-cap': 'round' },
              paint: { 'line-color': '#1E3A8A', 'line-width': 9, 'line-opacity': 0.8 }
            });
            map.addLayer({
              id: 'domy-route-line',
              type: 'line',
              source: 'domy-route',
              layout: { 'line-join': 'round', 'line-cap': 'round' },
              paint: { 'line-color': '#FF6B00', 'line-width': 5.5, 'line-opacity': 0.96 }
            });
          }
        } catch (e) {}

        var routeKey = coords.length + '_' + coords[0][0].toFixed(4) + '_' + coords[coords.length - 1][0].toFixed(4);
        if (!data.navigationMode && !userInteracting && lastFittedRouteKey !== routeKey) {
          lastFittedRouteKey = routeKey;
          try {
            var bounds = new maplibregl.LngLatBounds();
            coords.forEach(function(pt) { bounds.extend(pt); });
            map.fitBounds(bounds, { padding: 48, maxZoom: 16, duration: 750 });
          } catch (e) {}
        }
      } else {
        lastFittedRouteKey = '';
        try {
          if (map.getLayer('domy-route-line')) map.removeLayer('domy-route-line');
          if (map.getLayer('domy-route-casing')) map.removeLayer('domy-route-casing');
          if (map.getSource('domy-route')) map.removeSource('domy-route');
        } catch (e) {}
      }
    }

    function applyCamera(data, forceRecenter) {
      if (!map) return;
      if (userInteracting && !forceRecenter) return;

      if (data.navigationMode) {
        var focus = data.courierLocation || data.userLocation || data.center;
        if (focus) {
          var heading = (data.courierLocation && typeof data.courierLocation.bearing === 'number')
            ? data.courierLocation.bearing
            : 0;
          map.easeTo({
            center: [focus.longitude, focus.latitude],
            zoom: 17.3,
            pitch: 60,
            bearing: heading,
            padding: { top: 120, bottom: 20, left: 0, right: 0 },
            duration: forceRecenter ? 700 : 850,
            essential: true
          });
        }
        return;
      }

      // Modo 2D normal: quitar inclinación/rotación si veníamos de 3D
      if (map.getPitch() > 2 || Math.abs(map.getBearing()) > 2) {
        map.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 550 });
      }

      if (forceRecenter) {
        var target = data.userLocation || data.courierLocation || data.center;
        if (target) {
          map.flyTo({ center: [target.longitude, target.latitude], zoom: 15.5, pitch: 0, bearing: 0, duration: 700 });
        }
        return;
      }

      if (data.center && (!data.routeCoordinates || data.routeCoordinates.length === 0)) {
        var ck = data.center.latitude.toFixed(4) + ',' + data.center.longitude.toFixed(4);
        if (ck !== lastCenterKey) {
          lastCenterKey = ck;
          map.easeTo({ center: [data.center.longitude, data.center.latitude], zoom: data.zoom || 14.5, duration: 700 });
        }
      }
    }

    window.updateMapData = function(data) {
      lastData = data;
      if (!map) return;

      var mapEl = document.getElementById('map');
      if (mapEl) {
        if (data.darkMode) mapEl.classList.add('dark-map-mode');
        else mapEl.classList.remove('dark-map-mode');
      }

      if (data.origin) {
        setMarker('origin', [data.origin.longitude, data.origin.latitude],
          '<div style="background:#10b981;color:white;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:16px;box-shadow:0 3px 8px rgba(0,0,0,0.35);border:2px solid white;">📍</div>'
        );
      } else {
        setMarker('origin', null, '');
      }

      if (data.destination) {
        setMarker('destination', [data.destination.longitude, data.destination.latitude],
          '<div style="background:#ef4444;color:white;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:16px;box-shadow:0 3px 8px rgba(0,0,0,0.35);border:2px solid white;">🏁</div>'
        );
      } else {
        setMarker('destination', null, '');
      }

      var activeStopKeys = {};
      if (data.intermediateStops && data.intermediateStops.length > 0) {
        data.intermediateStops.forEach(function(stop, idx) {
          var k = 'stop_' + idx;
          activeStopKeys[k] = true;
          setMarker(k, [stop.longitude, stop.latitude],
            '<div style="background:#f59e0b;color:white;width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:bold;box-shadow:0 2px 6px rgba(0,0,0,0.3);border:2px solid white;">' + (idx + 1) + '</div>'
          );
        });
      }
      Object.keys(markers).forEach(function(k) {
        if (k.startsWith('stop_') && !activeStopKeys[k]) {
          markers[k].remove();
          delete markers[k];
        }
      });

      if (data.isSearching && (data.origin || data.userLocation)) {
        var rp = data.origin || data.userLocation;
        setMarker('radar_search', [rp.longitude, rp.latitude],
          '<div class="radar-container"><div class="radar-ring radar-ring-1"></div><div class="radar-ring radar-ring-2"></div><div class="radar-ring radar-ring-3"></div><div class="radar-core">📡</div></div>'
        );
      } else {
        setMarker('radar_search', null, '');
      }

      if (data.userLocation && !data.isSearching && !data.navigationMode) {
        setMarker('userLocation', [data.userLocation.longitude, data.userLocation.latitude],
          '<div class="user-gps-container"><div class="user-gps-pulse"></div><div class="user-gps-dot"></div></div>'
        );
      } else {
        setMarker('userLocation', null, '');
      }

      if (data.courierLocation) {
        var courierHtml = data.navigationMode
          ? createNavArrowSvg(0) // El mapa gira con el rumbo, la flecha apunta siempre al frente
          : '<div style="background:#ff6b00;color:white;width:36px;height:36px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:18px;box-shadow:0 4px 12px rgba(255,107,0,0.5);border:2px solid white;">🛵</div>';
        setMarker('courier', [data.courierLocation.longitude, data.courierLocation.latitude], courierHtml, data.navigationMode ? 'map' : 'viewport');
      } else {
        setMarker('courier', null, '');
      }

      var activeNearbyKeys = {};
      if (data.nearbyCouriers && data.nearbyCouriers.length > 0) {
        data.nearbyCouriers.forEach(function(c) {
          var k = 'nearby_' + c.id;
          activeNearbyKeys[k] = true;
          var icon = c.vehicleType === 'CAR' ? '🚗' : '🛵';
          var rot = typeof c.bearing === 'number' ? c.bearing : 0;
          setMarker(k, [c.longitude, c.latitude],
            '<div style="background:#0F172A;color:white;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:16px;box-shadow:0 3px 10px rgba(15,23,42,0.45);border:2px solid #FF6B00;transform:rotate(' + rot + 'deg);transition:transform 0.6s ease-out;">' + icon + '</div>'
          );
        });
      }
      Object.keys(markers).forEach(function(k) {
        if (k.startsWith('nearby_') && !activeNearbyKeys[k]) {
          markers[k].remove();
          delete markers[k];
        }
      });

      var activeOrderKeys = {};
      if (data.orderMarkers && data.orderMarkers.length > 0) {
        data.orderMarkers.forEach(function(o) {
          var k = 'order_' + o.id;
          activeOrderKeys[k] = true;
          var icon = o.serviceType === 'ERRAND' ? '🛒' : o.serviceType === 'TRANSPORT' ? '🛵' : '📦';
          var priceText = o.price ? '$' + Number(o.price).toLocaleString('es-CO') : 'Ver';
          var isSelected = data.selectedOrderId && data.selectedOrderId === o.id;
          var bgColor = isSelected ? '#FF6B00' : '#2563EB';
          var scale = isSelected ? 'scale(1.12)' : 'scale(1)';
          setMarker(k, [o.longitude, o.latitude],
            '<div onclick="event.stopPropagation(); window.selectOrderMarker(\\'' + o.id + '\\');" style="background:' + bgColor + ';color:white;padding:4px 8px;border-radius:14px;font-weight:800;font-size:11px;display:flex;align-items:center;gap:3px;box-shadow:0 4px 12px rgba(0,0,0,0.35);border:2px solid #ffffff;white-space:nowrap;cursor:pointer;transform:' + scale + ';transition:all 0.2s;"><span>' + icon + '</span><span>' + priceText + '</span></div>'
          );
        });
      }
      Object.keys(markers).forEach(function(k) {
        if (k.startsWith('order_') && !activeOrderKeys[k]) {
          markers[k].remove();
          delete markers[k];
        }
      });

      updateRouteLayer(data);
      applyCamera(data, false);
    };

    window.selectOrderMarker = function(orderId) {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'ORDER_MARKER_CLICK',
          orderId: orderId
        }));
      }
    };

    window.recenterMap = function(lat, lng) {
      userInteracting = false;
      if (userInteractResetTimer) {
        clearTimeout(userInteractResetTimer);
        userInteractResetTimer = null;
      }
      if (lastData && lastData.navigationMode) {
        applyCamera(lastData, true);
      } else if (map) {
        map.flyTo({ center: [lng, lat], zoom: 15.5, pitch: 0, bearing: 0, duration: 700 });
      }
    };

    window.zoomMap = function(delta) {
      if (map) {
        map.zoomTo(map.getZoom() + delta, { duration: 250 });
      }
    };

    function switchToFallbackRaster() {
      if (usedFallbackStyle || !map) return;
      usedFallbackStyle = true;
      try {
        map.setStyle(fallbackRasterStyle);
      } catch (e) {}
    }

    function init() {
      try {
        map = new maplibregl.Map({
          container: 'map',
          style: '${OPENFREEMAP_STYLE_URL}',
          center: [lastData.center.longitude, lastData.center.latitude],
          zoom: lastData.navigationMode ? 17.3 : (lastData.zoom || 14.5),
          pitch: lastData.navigationMode ? 60 : 0,
          bearing: (lastData.navigationMode && lastData.courierLocation && lastData.courierLocation.bearing) || 0,
          attributionControl: false
        });

        var fallbackTimer = setTimeout(function() {
          if (!styleReady) switchToFallbackRaster();
        }, 5500);

        map.on('style.load', function() {
          clearTimeout(fallbackTimer);
          styleReady = true;
          updateRouteLayer(lastData);
        });

        map.on('load', function() {
          clearTimeout(fallbackTimer);
          styleReady = true;
          window.updateMapData(lastData);
        });

        map.on('error', function() {
          if (!styleReady) {
            switchToFallbackRaster();
          }
        });

        map.on('dragstart', function() {
          userInteracting = true;
          if (userInteractResetTimer) clearTimeout(userInteractResetTimer);
          // Reactivar seguimiento automático suavemente tras 12s de inactividad
          userInteractResetTimer = setTimeout(function() {
            userInteracting = false;
          }, 12000);
        });

        map.on('click', function(e) {
          if (window.ReactNativeWebView) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'MAP_CLICK',
              latitude: e.lngLat.lat,
              longitude: e.lngLat.lng
            }));
          }
        });

        function notifyReady() {
          if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
            window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'MAP_READY' }));
          } else {
            setTimeout(notifyReady, 100);
          }
        }
        notifyReady();
      } catch (err) {
        // Fallback silencioso
      }
    }

    function checkReady() {
      if (typeof maplibregl !== 'undefined' && maplibregl.Map) {
        init();
      } else {
        setTimeout(checkReady, 60);
      }
    }

    if (document.readyState === 'complete' || document.readyState === 'interactive') {
      checkReady();
    } else {
      window.onload = checkReady;
    }
  </script>
</body>
</html>`;
}

export const UniversalMap: React.FC<UniversalMapProps> = ({
  center = DEFAULT_CITY_CENTER,
  zoom = 14,
  origin,
  destination,
  intermediateStops = [],
  routeCoordinates = [],
  courierLocation,
  userLocation,
  nearbyCouriers = [],
  orderMarkers = [],
  isSearching = false,
  darkMode = false,
  navigationMode = false,
  selectedOrderId = null,
  onOrderMarkerPress,
  onMapClick,
  onRouteCalculated,
  className = '',
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<any>(null);
  const nativeWebViewRef = useRef<any>(null);
  const [nativeMapReady, setNativeMapReady] = useState(false);
  const markersRef = useRef<{ [key: string]: any }>({});
  const lastFittedRouteRef = useRef<string>('');
  const [mapLoaded, setMapLoaded] = useState(false);
  const [streetRoute, setStreetRoute] = useState<StreetRouteResult | null>(null);
  // Permite alternar manualmente entre 3D y 2D; si navigationMode pasa a true, se activa automáticamente
  const [manual3DOverride, setManual3DOverride] = useState<boolean | null>(null);

  useEffect(() => {
    // Al cambiar el estado del viaje (navigationMode), sincronizar el modo automático
    setManual3DOverride(null);
  }, [navigationMode]);

  const is3DActive = manual3DOverride !== null ? manual3DOverride : navigationMode;

  // HTML inicial memoizado para carga inmediata en dispositivos móviles
  const nativeHtml = useMemo(() => {
    if (Platform.OS === 'web') return '';
    return buildNativeMapLibreHtml({
      center,
      zoom,
      darkMode,
      navigationMode: is3DActive,
      origin,
      destination,
      intermediateStops,
      routeCoordinates: streetRoute?.coordinates || routeCoordinates,
      courierLocation,
      userLocation,
      nearbyCouriers,
      orderMarkers,
      selectedOrderId,
      isSearching,
    });
  }, []);

  // Sincronizar datos reactivos con el mapa nativo MapLibre GL en tiempo real
  useEffect(() => {
    if (Platform.OS === 'web' || !nativeWebViewRef.current || !nativeMapReady) return;

    const payload = JSON.stringify({
      origin,
      destination,
      intermediateStops,
      routeCoordinates: streetRoute?.coordinates || routeCoordinates,
      courierLocation,
      userLocation,
      nearbyCouriers,
      orderMarkers,
      selectedOrderId,
      isSearching,
      darkMode,
      navigationMode: is3DActive,
      center,
      zoom,
    });

    nativeWebViewRef.current.injectJavaScript(`
      if (window.updateMapData) {
        window.updateMapData(${payload});
      }
      true;
    `);
  }, [
    center?.latitude,
    center?.longitude,
    zoom,
    origin?.latitude,
    origin?.longitude,
    destination?.latitude,
    destination?.longitude,
    JSON.stringify(intermediateStops),
    courierLocation?.latitude,
    courierLocation?.longitude,
    courierLocation?.bearing,
    userLocation?.latitude,
    userLocation?.longitude,
    JSON.stringify(nearbyCouriers),
    JSON.stringify(orderMarkers),
    selectedOrderId,
    isSearching,
    streetRoute,
    routeCoordinates,
    darkMode,
    is3DActive,
    nativeMapReady,
  ]);

  const handleNativeMessage = (event: any) => {
    try {
      const data = JSON.parse(event.nativeEvent.data);
      if (data.type === 'MAP_READY') {
        setNativeMapReady(true);
      } else if (data.type === 'MAP_CLICK') {
        onMapClick?.({ latitude: data.latitude, longitude: data.longitude });
      } else if (data.type === 'ORDER_MARKER_CLICK' && data.orderId) {
        onOrderMarkerPress?.(data.orderId);
      }
    } catch {
      // Ignorar mensajes no válidos
    }
  };

  // Obtener ruta real por calles mediante OSRM (soporta paradas intermedias múltiples)
  useEffect(() => {
    let isCurrent = true;
    if (origin && destination) {
      if (routeCoordinates && routeCoordinates.length > 0) {
        setStreetRoute({
          coordinates: routeCoordinates,
          distanceKm: 0,
          durationMinutes: 0,
        });
        onRouteCalculated?.(routeCoordinates);
      } else {
        routingService.getStreetRoute(origin, destination, intermediateStops).then((res) => {
          if (isCurrent) {
            setStreetRoute(res);
            onRouteCalculated?.(res.coordinates);
          }
        });
      }
    } else {
      setStreetRoute(null);
    }
    return () => {
      isCurrent = false;
    };
  }, [
    origin?.latitude,
    origin?.longitude,
    destination?.latitude,
    destination?.longitude,
    JSON.stringify(intermediateStops),
    routeCoordinates,
  ]);

  // Asegurar CSS de MapLibre en Web
  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const linkId = 'maplibre-gl-css';
      if (!document.getElementById(linkId)) {
        const link = document.createElement('link');
        link.id = linkId;
        link.rel = 'stylesheet';
        link.href = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css';
        document.head.appendChild(link);
      }

      const darkStyleId = 'maplibre-dark-mode-style';
      if (!document.getElementById(darkStyleId)) {
        const style = document.createElement('style');
        style.id = darkStyleId;
        style.textContent = `
          .dark-map-mode .maplibregl-canvas {
            filter: invert(90%) hue-rotate(180deg) brightness(85%) contrast(115%) !important;
          }
          @keyframes radar-ripple {
            0% { transform: scale(0.1); opacity: 0.95; }
            60% { opacity: 0.5; }
            100% { transform: scale(3.5); opacity: 0; }
          }
          @keyframes radar-pulse-core {
            0%, 100% { transform: scale(1); box-shadow: 0 0 15px rgba(255, 107, 0, 0.7); }
            50% { transform: scale(1.15); box-shadow: 0 0 30px rgba(255, 107, 0, 1); }
          }
        `;
        document.head.appendChild(style);
      }
    }
  }, []);

  // Inicializar mapa MapLibre en Web (OpenFreeMap vectorial con fallback a OSM raster)
  useEffect(() => {
    if (Platform.OS !== 'web' || !mapContainerRef.current) return;

    let isMounted = true;

    const initMap = async () => {
      try {
        const maplibreglModule = require('maplibre-gl');
        const maplibregl = maplibreglModule.default || maplibreglModule;

        if (!mapInstanceRef.current && mapContainerRef.current) {
          let fallbackApplied = false;
          const map = new maplibregl.Map({
            container: mapContainerRef.current as HTMLElement,
            style: OPENFREEMAP_STYLE_URL,
            center: [center.longitude, center.latitude],
            zoom: is3DActive ? 17.3 : zoom,
            pitch: is3DActive ? 60 : 0,
          });

          const fallbackTimer = setTimeout(() => {
            if (!fallbackApplied && !map.isStyleLoaded()) {
              fallbackApplied = true;
              try {
                map.setStyle(buildOsmRasterStyle());
              } catch {}
            }
          }, 5000);

          map.on('load', () => {
            clearTimeout(fallbackTimer);
            if (isMounted) setMapLoaded(true);
          });

          map.on('style.load', () => {
            clearTimeout(fallbackTimer);
            if (isMounted) setMapLoaded(true);
          });

          map.on('error', () => {
            if (!fallbackApplied && !map.isStyleLoaded()) {
              fallbackApplied = true;
              try {
                map.setStyle(buildOsmRasterStyle());
              } catch {}
            }
          });

          map.on('click', (e: any) => {
            if (onMapClick) {
              onMapClick({ latitude: e.lngLat.lat, longitude: e.lngLat.lng });
            }
          });

          mapInstanceRef.current = map;
        }
      } catch (err) {
        console.warn('Error inicializando MapLibre:', err);
      }
    };

    initMap();

    return () => {
      isMounted = false;
    };
  }, []);

  // Sincronizar cámara 2D / 3D en Web
  useEffect(() => {
    if (Platform.OS !== 'web' || !mapInstanceRef.current) return;
    const map = mapInstanceRef.current;

    if (is3DActive) {
      const focus = courierLocation || userLocation || center;
      if (focus) {
        map.easeTo({
          center: [focus.longitude, focus.latitude],
          zoom: 17.3,
          pitch: 60,
          bearing: courierLocation?.bearing || 0,
          duration: 800,
        });
      }
    } else if (center) {
      map.easeTo({
        center: [center.longitude, center.latitude],
        pitch: 0,
        bearing: 0,
        duration: 700,
      });
    }
  }, [
    is3DActive,
    courierLocation?.latitude,
    courierLocation?.longitude,
    courierLocation?.bearing,
    center?.latitude,
    center?.longitude,
  ]);

  // Actualizar marcadores y capas en Web
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || Platform.OS !== 'web') return;

    const renderMarkers = async () => {
      const maplibreglModule = require('maplibre-gl');
      const maplibregl = maplibreglModule.default || maplibreglModule;

      const updateOrCreateMarker = (
        key: string,
        coords: [number, number] | null,
        htmlContent: string
      ) => {
        if (!coords) {
          if (markersRef.current[key]) {
            markersRef.current[key].remove();
            delete markersRef.current[key];
          }
          return;
        }

        if (markersRef.current[key]) {
          const marker = markersRef.current[key];
          const el = marker.getElement();
          if (el) {
            el.style.transition = 'transform 1.1s cubic-bezier(0.25, 0.1, 0.25, 1)';
            if (el.innerHTML !== htmlContent) {
              el.innerHTML = htmlContent;
            }
          }
          marker.setLngLat(coords);
        } else {
          const el = document.createElement('div');
          el.innerHTML = htmlContent;
          el.style.cursor = 'pointer';
          el.style.transition = 'transform 1.1s cubic-bezier(0.25, 0.1, 0.25, 1)';

          const marker = new maplibregl.Marker({ element: el })
            .setLngLat(coords)
            .addTo(map);

          markersRef.current[key] = marker;
        }
      };

      if (userLocation && !is3DActive) {
        updateOrCreateMarker(
          'user_location',
          [userLocation.longitude, userLocation.latitude],
          `
          <div style="position: relative; display: flex; align-items: center; justify-content: center;">
            <div style="position: absolute; width: 32px; height: 32px; background: rgba(59, 130, 246, 0.25); border-radius: 50%;"></div>
            <div style="width: 16px; height: 16px; background: #2563EB; border: 3px solid #FFFFFF; border-radius: 50%; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.3);"></div>
          </div>
          `
        );
      } else {
        updateOrCreateMarker('user_location', null, '');
      }

      if (origin) {
        updateOrCreateMarker(
          'origin',
          [origin.longitude, origin.latitude],
          `
          <div style="display: flex; flex-direction: column; align-items: center; transform: translate(0, -10px);">
            <div style="background: #10B981; color: white; font-weight: 800; font-size: 11px; padding: 4px 8px; border-radius: 12px; box-shadow: 0 4px 8px rgba(0,0,0,0.25); display: flex; align-items: center; gap: 4px;">
              <span>📍</span> <span>Recogida</span>
            </div>
            <div style="width: 2px; height: 8px; background: #10B981;"></div>
          </div>
          `
        );
      } else {
        updateOrCreateMarker('origin', null, '');
      }

      const radarPoint = origin || userLocation;
      if (isSearching && radarPoint) {
        updateOrCreateMarker(
          'radar_search',
          [radarPoint.longitude, radarPoint.latitude],
          `
          <div style="position: relative; display: flex; align-items: center; justify-content: center; pointer-events: none;">
            <div style="position: absolute; width: 140px; height: 140px; border-radius: 50%; border: 2.5px solid rgba(255, 107, 0, 0.85); background: radial-gradient(circle, rgba(255, 107, 0, 0.28) 0%, rgba(255, 107, 0, 0) 70%); animation: radar-ripple 2.4s cubic-bezier(0.2, 0.8, 0.4, 1) infinite;"></div>
            <div style="position: relative; width: 34px; height: 34px; border-radius: 50%; background: #FF6B00; border: 3px solid #FFFFFF; display: flex; align-items: center; justify-content: center; animation: radar-pulse-core 1.2s ease-in-out infinite; box-shadow: 0 4px 15px rgba(255, 107, 0, 0.7);">
              <span style="font-size: 16px;">📡</span>
            </div>
          </div>
          `
        );
      } else {
        updateOrCreateMarker('radar_search', null, '');
      }

      if (destination) {
        updateOrCreateMarker(
          'destination',
          [destination.longitude, destination.latitude],
          `
          <div style="display: flex; flex-direction: column; align-items: center; transform: translate(0, -10px);">
            <div style="background: #EF4444; color: white; font-weight: 800; font-size: 11px; padding: 4px 8px; border-radius: 12px; box-shadow: 0 4px 8px rgba(0,0,0,0.25); display: flex; align-items: center; gap: 4px;">
              <span>🏁</span> <span>Entrega</span>
            </div>
            <div style="width: 2px; height: 8px; background: #EF4444;"></div>
          </div>
          `
        );
      } else {
        updateOrCreateMarker('destination', null, '');
      }

      const currentStopKeys = new Set((intermediateStops || []).map((_, idx) => `stop_${idx}`));
      Object.keys(markersRef.current).forEach((k) => {
        if (k.startsWith('stop_') && !currentStopKeys.has(k)) {
          markersRef.current[k].remove();
          delete markersRef.current[k];
        }
      });

      (intermediateStops || []).forEach((stop, idx) => {
        updateOrCreateMarker(
          `stop_${idx}`,
          [stop.longitude, stop.latitude],
          `
          <div style="background: #F59E0B; color: white; font-weight: 800; font-size: 11px; padding: 4px 8px; border-radius: 12px; box-shadow: 0 4px 8px rgba(0,0,0,0.25); border: 1.5px solid #FFFFFF;">
            🟡 Parada ${idx + 1}
          </div>
          `
        );
      });

      if (courierLocation) {
        const courierHtml = is3DActive
          ? `<svg width="40" height="40" viewBox="0 0 40 40" style="filter: drop-shadow(0 4px 8px rgba(0,0,0,0.45));"><circle cx="20" cy="20" r="17" fill="#0F172A" stroke="#FFFFFF" stroke-width="3"/><path d="M20 7 L30 29 L20 24 L10 29 Z" fill="#FF6B00" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round"/></svg>`
          : `<div style="background: #FF6B00; color: white; padding: 6px 10px; border-radius: 20px; font-weight: 900; font-size: 12px; box-shadow: 0 4px 12px rgba(255, 107, 0, 0.4); display: flex; align-items: center; gap: 4px;"><span style="font-size: 15px;">🛵</span><span>Conductor</span></div>`;
        updateOrCreateMarker('courier_live', [courierLocation.longitude, courierLocation.latitude], courierHtml);
      } else {
        updateOrCreateMarker('courier_live', null, '');
      }

      const currentNearbyKeys = new Set(nearbyCouriers.map((c) => `nearby_${c.id}`));
      Object.keys(markersRef.current).forEach((k) => {
        if (k.startsWith('nearby_') && !currentNearbyKeys.has(k)) {
          markersRef.current[k].remove();
          delete markersRef.current[k];
        }
      });

      nearbyCouriers.forEach((courier) => {
        const icon = courier.vehicleType === 'CAR' ? '🚗' : '🛵';
        updateOrCreateMarker(
          `nearby_${courier.id}`,
          [courier.longitude, courier.latitude],
          `<div style="background: white; border: 2px solid #0F172A; border-radius: 50%; width: 34px; height: 34px; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 8px rgba(0,0,0,0.25); transform: rotate(${courier.bearing || 0}deg);"><span style="font-size: 18px;">${icon}</span></div>`
        );
      });

      const currentOrderKeys = new Set(orderMarkers.map((o) => `order_${o.id}`));
      Object.keys(markersRef.current).forEach((k) => {
        if (k.startsWith('order_') && !currentOrderKeys.has(k)) {
          markersRef.current[k].remove();
          delete markersRef.current[k];
        }
      });

      orderMarkers.forEach((order) => {
        const icon = order.serviceType === 'ERRAND' ? '🛒' : order.serviceType === 'TRANSPORT' ? '🛵' : '📦';
        const priceText = order.price ? `$${order.price.toLocaleString('es-CO')}` : 'Ver';
        const isSelected = selectedOrderId === order.id;
        const bgColor = isSelected ? '#FF6B00' : '#2563EB';
        const key = `order_${order.id}`;
        updateOrCreateMarker(
          key,
          [order.longitude, order.latitude],
          `<div style="background: ${bgColor}; color: white; padding: 4px 8px; border-radius: 14px; font-weight: 800; font-size: 11px; box-shadow: 0 4px 12px rgba(0,0,0,0.35); display: flex; align-items: center; gap: 4px; white-space: nowrap; border: 2px solid #FFFFFF; transform: ${isSelected ? 'scale(1.12)' : 'scale(1)'};"><span>${icon}</span><span>${priceText}</span></div>`
        );
        const markerEl = markersRef.current[key]?.getElement?.();
        if (markerEl) {
          markerEl.onclick = (e: any) => {
            e?.stopPropagation?.();
            onOrderMarkerPress?.(order.id);
          };
        }
      });

      const activeCoordinates =
        streetRoute && streetRoute.coordinates.length > 0
          ? streetRoute.coordinates
          : origin && destination
          ? [
              [origin.longitude, origin.latitude],
              [destination.longitude, destination.latitude],
            ]
          : [];

      if (origin && destination && activeCoordinates.length > 0) {
        const routeData = {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: activeCoordinates },
        };

        const isStyleReady = map.isStyleLoaded ? map.isStyleLoaded() : mapLoaded;

        if (map.getSource('route-line')) {
          (map.getSource('route-line') as any).setData(routeData);
        } else if (isStyleReady) {
          try {
            map.addSource('route-line', { type: 'geojson', data: routeData });
            map.addLayer({
              id: 'route-line-casing',
              type: 'line',
              source: 'route-line',
              layout: { 'line-join': 'round', 'line-cap': 'round' },
              paint: { 'line-color': '#1E3A8A', 'line-width': 8.5, 'line-opacity': 0.78 },
            });
            map.addLayer({
              id: 'route-line-layer',
              type: 'line',
              source: 'route-line',
              layout: { 'line-join': 'round', 'line-cap': 'round' },
              paint: { 'line-color': '#FF6B00', 'line-width': 5.5, 'line-opacity': 0.96 },
            });
          } catch {}
        }

        const routeHash = `${origin.latitude.toFixed(4)},${origin.longitude.toFixed(4)}_${destination.latitude.toFixed(4)},${destination.longitude.toFixed(4)}_${activeCoordinates.length}`;
        if (!is3DActive && activeCoordinates.length > 1 && lastFittedRouteRef.current !== routeHash) {
          lastFittedRouteRef.current = routeHash;
          try {
            const bounds = new maplibregl.LngLatBounds();
            activeCoordinates.forEach((coord: number[]) => {
              if (coord && coord.length >= 2) bounds.extend([coord[0], coord[1]]);
            });
            map.fitBounds(bounds, {
              padding: { top: 60, bottom: 80, left: 40, right: 40 },
              maxZoom: 16,
              duration: 900,
            });
          } catch {}
        }
      } else {
        if (map.getLayer('route-line-casing')) map.removeLayer('route-line-casing');
        if (map.getLayer('route-line-layer')) map.removeLayer('route-line-layer');
        if (map.getSource('route-line')) map.removeSource('route-line');
      }
    };

    renderMarkers();
  }, [
    origin?.latitude,
    origin?.longitude,
    destination?.latitude,
    destination?.longitude,
    courierLocation?.latitude,
    courierLocation?.longitude,
    userLocation?.latitude,
    userLocation?.longitude,
    nearbyCouriers,
    orderMarkers,
    selectedOrderId,
    isSearching,
    is3DActive,
    streetRoute,
    mapLoaded,
  ]);

  const handleRecenter = () => {
    const target = courierLocation || userLocation || center;
    if (Platform.OS === 'web') {
      if (mapInstanceRef.current && target) {
        mapInstanceRef.current.flyTo({
          center: [target.longitude, target.latitude],
          zoom: is3DActive ? 17.3 : 15.5,
          pitch: is3DActive ? 60 : 0,
          bearing: is3DActive ? courierLocation?.bearing || 0 : 0,
          essential: true,
        });
      }
    } else {
      nativeWebViewRef.current?.injectJavaScript(`
        if (window.recenterMap) {
          window.recenterMap(${target.latitude}, ${target.longitude});
        }
        true;
      `);
    }
  };

  const handleZoom = (delta: number) => {
    if (Platform.OS === 'web') {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.zoomTo(mapInstanceRef.current.getZoom() + delta);
      }
    } else {
      nativeWebViewRef.current?.injectJavaScript(`
        if (window.zoomMap) {
          window.zoomMap(${delta});
        }
        true;
      `);
    }
  };

  const handleOpenGoogleMaps = () => {
    if (destination) {
      const url = routingService.getGoogleMapsNavUrl(destination, origin);
      if (Platform.OS === 'web') window.open(url, '_blank');
      else Linking.openURL(url).catch(() => {});
    }
  };

  const handleOpenWaze = () => {
    if (destination) {
      const url = routingService.getWazeNavUrl(destination);
      if (Platform.OS === 'web') window.open(url, '_blank');
      else Linking.openURL(url).catch(() => {});
    }
  };

  return (
    <View className={`w-full h-full relative overflow-hidden bg-slate-100 ${className}`}>
      {Platform.OS === 'web' ? (
        // @ts-ignore
        <div
          ref={mapContainerRef}
          className={darkMode ? 'dark-map-mode' : ''}
          style={{ width: '100%', height: '100%', position: 'absolute', top: 0, left: 0 }}
        />
      ) : NativeWebView ? (
        <NativeWebView
          ref={nativeWebViewRef}
          originWhitelist={['*']}
          source={{ html: nativeHtml }}
          onMessage={handleNativeMessage}
          onLoadEnd={() => setNativeMapReady(true)}
          onRenderProcessGone={(event: any) => {
            console.warn('WebView render process terminated:', event?.nativeEvent?.didCrash);
            try {
              nativeWebViewRef.current?.reload();
            } catch {}
          }}
          onError={(event: any) => {
            console.warn('WebView map error intercepted:', event?.nativeEvent);
          }}
          style={{ width: '100%', height: '100%', backgroundColor: darkMode ? '#0f172a' : '#f1f5f9' }}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          mixedContentMode="always"
          allowsInlineMediaPlayback={true}
          scalesPageToFit={false}
          scrollEnabled={false}
          bounces={false}
        />
      ) : (
        <View className="flex-1 items-center justify-center p-4">
          <Text className="text-slate-500 font-medium text-center">
            Cargando Mapa DOMY 3D...
          </Text>
        </View>
      )}

      {/* Indicador superior y distancia/tiempo */}
      <View className="absolute top-4 left-4 right-4 flex-row items-center justify-between pointer-events-none z-10">
        <View
          className={`${
            darkMode ? 'bg-slate-900/95 border-slate-700' : 'bg-white/95 border-slate-200'
          } backdrop-blur-md px-3 py-1.5 rounded-full border shadow-md flex-row items-center gap-2 pointer-events-auto`}
        >
          <View className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
          <Text className={`text-xs font-bold ${darkMode ? 'text-slate-100' : 'text-slate-800'}`}>
            {is3DActive ? '🧭 Navegación 3D' : darkMode ? '🌙 Mapa Nocturno' : 'DOMY Mapa Live'}
          </Text>
        </View>

        {streetRoute && streetRoute.distanceKm > 0 && (
          <View className="bg-slate-900/90 backdrop-blur-md px-3.5 py-1.5 rounded-full shadow-lg flex-row items-center gap-1.5 pointer-events-auto">
            <Text className="text-xs font-bold text-white">
              🚗 {streetRoute.distanceKm} km • ~{streetRoute.durationMinutes} min
            </Text>
          </View>
        )}
      </View>

      {/* Botones de Navegación Externa Waze / Google Maps si hay destino */}
      {destination && (
        <View className="absolute top-14 right-4 flex-row gap-2 z-10">
          <TouchableOpacity
            onPress={handleOpenGoogleMaps}
            className={`${
              darkMode ? 'bg-slate-900/95 border-slate-700' : 'bg-white/95 border-slate-200'
            } backdrop-blur-md px-3 py-1.5 rounded-full border shadow-md flex-row items-center gap-1 active:opacity-80`}
          >
            <Text className="text-xs font-bold text-blue-500">🗺️ Maps</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={handleOpenWaze}
            className={`${
              darkMode ? 'bg-slate-900/95 border-slate-700' : 'bg-white/95 border-slate-200'
            } backdrop-blur-md px-3 py-1.5 rounded-full border shadow-md flex-row items-center gap-1 active:opacity-80`}
          >
            <Text className="text-xs font-bold text-cyan-500">🚙 Waze</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Controles de Mapa Flotantes (incluye Toggle 3D / 2D estilo Uber/Waze) */}
      <View className="absolute bottom-5 right-4 gap-2 z-10">
        <TouchableOpacity
          onPress={() => setManual3DOverride(!is3DActive)}
          className={`w-11 h-11 rounded-full items-center justify-center shadow-lg border ${
            is3DActive
              ? 'bg-primary border-orange-400'
              : darkMode
              ? 'bg-slate-800 border-slate-700'
              : 'bg-white border-slate-200'
          }`}
          accessibilityLabel={is3DActive ? 'Cambiar a vista 2D' : 'Activar navegación 3D'}
        >
          <Text className={`text-xs font-black ${is3DActive ? 'text-white' : darkMode ? 'text-white' : 'text-slate-800'}`}>
            {is3DActive ? '3D' : '2D'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={handleRecenter}
          className={`w-11 h-11 ${
            darkMode ? 'bg-slate-800 border-slate-700 active:bg-slate-700' : 'bg-white border-slate-200 active:bg-slate-100'
          } rounded-full items-center justify-center shadow-lg border`}
        >
          <Text className="text-lg">🎯</Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => handleZoom(1)}
          className={`w-11 h-11 ${
            darkMode ? 'bg-slate-800 border-slate-700 active:bg-slate-700' : 'bg-white border-slate-200 active:bg-slate-100'
          } rounded-full items-center justify-center shadow-lg border`}
        >
          <Text className={`text-lg font-bold ${darkMode ? 'text-white' : 'text-slate-800'}`}>＋</Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => handleZoom(-1)}
          className={`w-11 h-11 ${
            darkMode ? 'bg-slate-800 border-slate-700 active:bg-slate-700' : 'bg-white border-slate-200 active:bg-slate-100'
          } rounded-full items-center justify-center shadow-lg border`}
        >
          <Text className={`text-lg font-bold ${darkMode ? 'text-white' : 'text-slate-800'}`}>－</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};
