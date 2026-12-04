import { Platform } from 'react-native';
import { getSocket } from './socket';
import { appStorage } from './storage';
import { api } from './api';
import { notificationService } from './notificationService';
import { computeBearingDegrees, haversineDistanceMeters } from './routeDeviationService';
import { SOCKET_EVENTS } from '@plataforma/shared';

let Location: any = null;
let TaskManager: any = null;
if (Platform.OS !== 'web') {
  try {
    Location = require('expo-location');
    TaskManager = require('expo-task-manager');
  } catch {
    Location = null;
    TaskManager = null;
  }
}

export const LOCATION_TASK_NAME = 'background-location-task';

export interface LiveLocationPoint {
  latitude: number;
  longitude: number;
  bearing: number;
  speed: number;
}

type LocationListener = (loc: LiveLocationPoint) => void;

let activeOrdersList: string[] = [];
const locationListeners = new Set<LocationListener>();
let lastHttpHeartbeatAt = 0;
let lastBackgroundOrderPollAt = 0;
let lastEmitAt = 0;
let lastKnownPoint: { latitude: number; longitude: number; bearing: number } | null = null;

export const markOrderIdsAsSeen = (orderIds: string[]) => {
  const existing = appStorage.getJSON<string[]>('seen_order_ids') || [];
  const merged = Array.from(new Set([...orderIds, ...existing])).slice(0, 60);
  appStorage.setJSON('seen_order_ids', merged);
};

/**
 * En segundo plano (cuando Android suspende WebSockets), aprovecha el Foreground Service de GPS
 * para consultar órdenes nuevas cada ~12s SOLO si el conductor está marcado como DISPONIBLE
 * y disparar notificaciones nativas agrupadas de inmediato.
 */
const checkBackgroundOrdersAndNotify = async (token: string) => {
  if (Platform.OS === 'web' || notificationService.isAppInForeground()) return;

  const now = Date.now();
  if (now - lastBackgroundOrderPollAt < 12000) return;
  lastBackgroundOrderPollAt = now;

  const isOnlineFlag = await appStorage.getItemAsync('courier_is_online');
  if (isOnlineFlag === 'false') return;

  try {
    const res = await api.get<any[]>('/api/orders/available', {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 6000,
    });
    if (!Array.isArray(res.data) || res.data.length === 0) return;

    const seenIds = (await appStorage.getJSONAsync<string[]>('seen_order_ids')) || [];
    const seenSet = new Set(seenIds);

    const newOrders = res.data.filter((o) => o?.orderId && !seenSet.has(o.orderId));
    const clientCounters = res.data.filter(
      (o) => o?.myBid?.lastOfferedBy === 'CLIENT' && !seenSet.has(`counter_${o.orderId}_${o.myBid.bidAmount}`)
    );

    if (newOrders.length > 0) {
      const latest = newOrders[0];
      const formattedPrice = Number(latest.offeredPrice || 0).toLocaleString('es-CO');
      await notificationService.showSystemNotification({
        title:
          newOrders.length > 1
            ? `🔔 ${newOrders.length} nuevos servicios disponibles`
            : '🔔 ¡Nuevo Servicio Disponible!',
        groupedTitle: (c) => `🔔 ${c} nuevos servicios disponibles`,
        body: `Desde ${latest.originAddress || 'tu zona'} hasta ${latest.destinationAddress || 'destino'} • $${formattedPrice} COP`,
        sound: true,
        groupKey: 'domy_new_orders',
        data: { orderId: latest.orderId, type: 'NEW_ORDER' },
      });
      markOrderIdsAsSeen(newOrders.map((o) => o.orderId));
    }

    if (clientCounters.length > 0) {
      const latestCounter = clientCounters[0];
      const amount = Number(latestCounter.myBid.bidAmount || 0).toLocaleString('es-CO');
      await notificationService.showSystemNotification({
        title: '💬 ¡Contraoferta del Cliente!',
        body: `El cliente propone $${amount} COP. Abre DOMY para aceptar o negociar.`,
        sound: true,
        groupKey: `counter_${latestCounter.orderId}`,
        data: { orderId: latestCounter.orderId, type: 'BID_COUNTER_CLIENT' },
      });
      markOrderIdsAsSeen(
        clientCounters.map((o) => `counter_${o.orderId}_${o.myBid.bidAmount}`)
      );
    }
  } catch {
    // Reintentar en el próximo tick del Foreground Service
  }
};

const notifyLocationListeners = (point: LiveLocationPoint) => {
  locationListeners.forEach((cb) => {
    try {
      cb(point);
    } catch {
      // No interrumpir otros suscriptores
    }
  });
};

const resolveSmartBearing = (rawHeading: number, latitude: number, longitude: number): number => {
  if (typeof rawHeading === 'number' && Number.isFinite(rawHeading) && rawHeading > 0) {
    return rawHeading;
  }
  if (lastKnownPoint) {
    const movedMeters = haversineDistanceMeters(
      lastKnownPoint.latitude,
      lastKnownPoint.longitude,
      latitude,
      longitude
    );
    if (movedMeters >= 3) {
      return Math.round(
        computeBearingDegrees(lastKnownPoint.latitude, lastKnownPoint.longitude, latitude, longitude)
      );
    }
    return lastKnownPoint.bearing;
  }
  return 0;
};

const sendCourierLocationUpdate = async (coords: LiveLocationPoint, forceImmediate = false) => {
  const now = Date.now();
  // Evitar emisiones duplicadas demasiado seguidas cuando foreground + background disparan a la vez
  if (!forceImmediate && now - lastEmitAt < 1800) {
    return;
  }
  lastEmitAt = now;

  const computedBearing = resolveSmartBearing(coords.bearing, coords.latitude, coords.longitude);
  const enrichedCoords: LiveLocationPoint = {
    ...coords,
    bearing: computedBearing,
  };

  lastKnownPoint = {
    latitude: enrichedCoords.latitude,
    longitude: enrichedCoords.longitude,
    bearing: enrichedCoords.bearing,
  };

  appStorage.setJSON('last_known_location', {
    latitude: enrichedCoords.latitude,
    longitude: enrichedCoords.longitude,
  });

  notifyLocationListeners(enrichedCoords);

  const storedOrders = await appStorage.getJSONAsync<string[]>('active_order_ids');
  const activeOrderIds =
    Array.isArray(storedOrders) && storedOrders.length > 0 ? storedOrders : activeOrdersList;

  const payload = {
    ...enrichedCoords,
    activeOrderIds,
  };

  // 1. Enviar vía Socket en tiempo real si está conectado
  let sentViaSocket = false;
  try {
    const socket = getSocket();
    if (socket && socket.connected) {
      socket.emit(SOCKET_EVENTS.LOCATION_UPDATE, payload);
      sentViaSocket = true;
    }
  } catch {
    sentViaSocket = false;
  }

  // 2. Puente HTTP de respaldo: siempre si el socket está dormido/desconectado o forzado,
  //    o cada 6s como latido de persistencia para máxima fluidez en entregas activas.
  const shouldPostHttp = forceImmediate || !sentViaSocket || now - lastHttpHeartbeatAt >= 6000;
  const token = await appStorage.getItemAsync('auth_token');
  if (token) {
    if (shouldPostHttp) {
      lastHttpHeartbeatAt = now;
      api
        .post('/api/orders/courier/location', payload, {
          headers: { Authorization: `Bearer ${token}` },
        })
        .catch(() => {});
    }
    // 3. Verificación silenciosa de pedidos y contraofertas nuevas en segundo plano
    await checkBackgroundOrdersAndNotify(token);
  }
};

export const setActiveOrdersForTracker = (orderIds: string[]) => {
  activeOrdersList = orderIds;
  appStorage.setJSON('active_order_ids', orderIds);
};

// Definir la tarea en segundo plano a nivel global (importada desde app/_layout.tsx)
if (Platform.OS !== 'web' && TaskManager) {
  try {
    TaskManager.defineTask(LOCATION_TASK_NAME, async ({ data, error }: any) => {
      if (error) {
        console.warn('Error en tarea de ubicación en segundo plano:', error);
        return;
      }
      if (data) {
        const { locations } = data as { locations: any[] };
        const location = locations?.[locations.length - 1] || locations?.[0];
        if (location) {
          const coords: LiveLocationPoint = {
            latitude: location.coords.latitude,
            longitude: location.coords.longitude,
            bearing: typeof location.coords.heading === 'number' && location.coords.heading >= 0 ? location.coords.heading : 0,
            speed: typeof location.coords.speed === 'number' && location.coords.speed >= 0 ? location.coords.speed : 0,
          };
          await sendCourierLocationUpdate(coords);
        }
      }
    });
  } catch (err) {
    console.warn('TaskManager.defineTask no disponible en este entorno:', err);
  }
}

let webWatchId: number | null = null;
let webPollInterval: ReturnType<typeof setInterval> | null = null;
let nativeWatchSubscription: { remove: () => void } | null = null;
let nativeHeartbeatInterval: ReturnType<typeof setInterval> | null = null;

export const locationTracker = {
  getCachedLocation(): { latitude: number; longitude: number } | null {
    return appStorage.getJSON<{ latitude: number; longitude: number }>('last_known_location');
  },

  subscribeLocation(listener: LocationListener): () => void {
    locationListeners.add(listener);
    return () => {
      locationListeners.delete(listener);
    };
  },

  async hasBackgroundPermission(): Promise<boolean> {
    if (Platform.OS === 'web') return true;
    if (!Location) return false;
    try {
      const { status } = await Location.getBackgroundPermissionsAsync();
      return status === 'granted';
    } catch {
      return false;
    }
  },

  async requestPermissions(requestBackground = true): Promise<boolean> {
    if (Platform.OS === 'web') {
      if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
        if (navigator.permissions && navigator.permissions.query) {
          try {
            const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
            if (status.state === 'granted') {
              appStorage.setItem('gps_permission_granted', 'true');
              return true;
            }
          } catch {
            // Continuar con solicitud normal
          }
        }

        return new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              const loc = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
              appStorage.setJSON('last_known_location', loc);
              appStorage.setItem('gps_permission_granted', 'true');
              resolve(true);
            },
            () => {
              navigator.geolocation.getCurrentPosition(
                (pos) => {
                  const loc = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
                  appStorage.setJSON('last_known_location', loc);
                  appStorage.setItem('gps_permission_granted', 'true');
                  resolve(true);
                },
                (err) => {
                  console.warn('Permiso GPS navegador no otorgado:', err.message);
                  resolve(false);
                },
                { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
              );
            },
            { enableHighAccuracy: true, timeout: 6000 }
          );
        });
      }
      return false;
    }

    if (!Location) return false;
    try {
      const { status: foregroundStatus } = await Location.requestForegroundPermissionsAsync();
      if (foregroundStatus !== 'granted') return false;

      appStorage.setItem('gps_permission_granted', 'true');

      if (requestBackground) {
        try {
          const { status: bgStatus } = await Location.getBackgroundPermissionsAsync();
          if (bgStatus !== 'granted') {
            await Location.requestBackgroundPermissionsAsync();
          }
        } catch {
          // En Android 11+ el permiso "Todo el tiempo" puede requerir ajuste manual
        }
      }

      return true;
    } catch {
      return false;
    }
  },

  async getCurrentLocation(): Promise<{ latitude: number; longitude: number; bearing?: number } | null> {
    if (Platform.OS === 'web') {
      if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
        return new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              const loc = {
                latitude: pos.coords.latitude,
                longitude: pos.coords.longitude,
                bearing: pos.coords.heading || 0,
              };
              appStorage.setJSON('last_known_location', { latitude: loc.latitude, longitude: loc.longitude });
              resolve(loc);
            },
            () => {
              navigator.geolocation.getCurrentPosition(
                (pos) => {
                  const loc = {
                    latitude: pos.coords.latitude,
                    longitude: pos.coords.longitude,
                    bearing: pos.coords.heading || 0,
                  };
                  appStorage.setJSON('last_known_location', { latitude: loc.latitude, longitude: loc.longitude });
                  resolve(loc);
                },
                () => {
                  resolve(locationTracker.getCachedLocation());
                },
                { enableHighAccuracy: false, timeout: 8000, maximumAge: 120000 }
              );
            },
            { enableHighAccuracy: true, timeout: 5000 }
          );
        });
      }
      return locationTracker.getCachedLocation();
    }

    if (!Location) return locationTracker.getCachedLocation();
    try {
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      const coords = {
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
        bearing: typeof loc.coords.heading === 'number' && loc.coords.heading >= 0 ? loc.coords.heading : 0,
      };
      appStorage.setJSON('last_known_location', { latitude: coords.latitude, longitude: coords.longitude });
      return coords;
    } catch {
      return locationTracker.getCachedLocation();
    }
  },

  /**
   * Fuerza un envío inmediato de la posición GPS actual del conductor al servidor y al cliente.
   * Ideal al aceptar un servicio o cambiar de estado (Llegué / Recogido / En ruta).
   */
  async emitCurrentLocationNow(): Promise<void> {
    const loc = await this.getCurrentLocation();
    if (loc) {
      await sendCourierLocationUpdate(
        {
          latitude: loc.latitude,
          longitude: loc.longitude,
          bearing: loc.bearing || 0,
          speed: 0,
        },
        true
      );
    }
  },

  async startTracking(orderIds: string[] = []) {
    activeOrdersList = orderIds;
    appStorage.setJSON('active_order_ids', orderIds);

    // Emitir posición actual de inmediato para que el cliente vea al conductor sin demora
    this.emitCurrentLocationNow().catch(() => {});

    if (Platform.OS === 'web') {
      if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
        if (webWatchId !== null) {
          navigator.geolocation.clearWatch(webWatchId);
          webWatchId = null;
        }
        if (webPollInterval !== null) {
          clearInterval(webPollInterval);
          webPollInterval = null;
        }

        const emitPosition = (pos: GeolocationPosition) => {
          sendCourierLocationUpdate({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            bearing: typeof pos.coords.heading === 'number' && pos.coords.heading >= 0 ? pos.coords.heading : 0,
            speed: typeof pos.coords.speed === 'number' && pos.coords.speed >= 0 ? pos.coords.speed : 0,
          }).catch(() => {});
        };

        webWatchId = navigator.geolocation.watchPosition(
          emitPosition,
          (err) => console.warn('Error rastreando GPS web:', err.message),
          { enableHighAccuracy: true, maximumAge: 2000, timeout: 8000 }
        );

        webPollInterval = setInterval(() => {
          navigator.geolocation.getCurrentPosition(
            emitPosition,
            () => {},
            { enableHighAccuracy: true, maximumAge: 2000, timeout: 5000 }
          );
        }, 3500);
      }
      return;
    }

    if (!Location) return;

    // 1. SIEMPRE mantener watchPositionAsync activo en primer plano (garantiza movimiento fluido cada 2s
    //    en TODOS los celulares Android incluso si el OEM retrasa tareas de fondo o solo hay permiso primer plano)
    try {
      if (!nativeWatchSubscription) {
        nativeWatchSubscription = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.BestForNavigation,
            timeInterval: 2000,
            distanceInterval: 2,
          },
          (location: any) => {
            sendCourierLocationUpdate({
              latitude: location.coords.latitude,
              longitude: location.coords.longitude,
              bearing:
                typeof location.coords.heading === 'number' && location.coords.heading >= 0
                  ? location.coords.heading
                  : 0,
              speed:
                typeof location.coords.speed === 'number' && location.coords.speed >= 0
                  ? location.coords.speed
                  : 0,
            }).catch(() => {});
          }
        );
      }
    } catch (watchErr) {
      console.warn('Error iniciando watchPositionAsync:', watchErr);
    }

    // 2. Latido de seguridad cada 6s si ningún sensor disparó (ej. parado en semáforo o GPS OEM pausado)
    if (!nativeHeartbeatInterval) {
      nativeHeartbeatInterval = setInterval(() => {
        if (Date.now() - lastEmitAt >= 5500) {
          Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })
            .then((loc: any) => {
              if (loc?.coords) {
                sendCourierLocationUpdate({
                  latitude: loc.coords.latitude,
                  longitude: loc.coords.longitude,
                  bearing: typeof loc.coords.heading === 'number' && loc.coords.heading >= 0 ? loc.coords.heading : 0,
                  speed: typeof loc.coords.speed === 'number' && loc.coords.speed >= 0 ? loc.coords.speed : 0,
                }).catch(() => {});
              }
            })
            .catch(() => {});
        }
      }, 6000);
    }

    // 3. Servicio Foreground en segundo plano para continuidad total con pantalla bloqueada
    try {
      const hasStarted = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME);
      if (!hasStarted) {
        await Location.startLocationUpdatesAsync(LOCATION_TASK_NAME, {
          accuracy: Location.Accuracy.BestForNavigation,
          timeInterval: 3000,
          distanceInterval: 2,
          deferredUpdatesInterval: 0,
          deferredUpdatesDistance: 0,
          pausesUpdatesAutomatically: false,
          activityType: Location.ActivityType?.AutomotiveNavigation,
          showsBackgroundLocationIndicator: true,
          foregroundService: {
            notificationTitle: '⚡ DOMY Conductor Activo',
            notificationBody: 'Transmitiendo posición GPS en tiempo real',
            notificationColor: '#FF6B00',
            killServiceOnDestroy: false,
          },
        });
      }
    } catch (err) {
      console.warn('Foreground Service de segundo plano no disponible (watchPositionAsync activo):', err);
    }
  },

  async stopTracking(force = false) {
    if (Platform.OS === 'web') {
      if (webWatchId !== null && typeof navigator !== 'undefined') {
        navigator.geolocation.clearWatch(webWatchId);
        webWatchId = null;
      }
      if (webPollInterval !== null) {
        clearInterval(webPollInterval);
        webPollInterval = null;
      }
      return;
    }

    if (force && nativeWatchSubscription) {
      nativeWatchSubscription.remove();
      nativeWatchSubscription = null;
    }

    if (force && nativeHeartbeatInterval) {
      clearInterval(nativeHeartbeatInterval);
      nativeHeartbeatInterval = null;
    }

    if (force && Location) {
      try {
        const hasStarted = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME);
        if (hasStarted) {
          await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
        }
      } catch {
        // Ignorar error al detener tarea en segundo plano
      }
    }
  },
};
