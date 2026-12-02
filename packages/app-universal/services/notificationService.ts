import { AppState, AppStateStatus, Platform } from 'react-native';
import { soundNotification } from './soundNotification';
import { api } from './api';
import { appStorage } from './storage';

let Notifications: any = null;
let Constants: any = null;

// Seguimiento reactivo del estado de la app (primer plano vs segundo plano)
let currentAppState: AppStateStatus = Platform.OS === 'web' ? 'active' : AppState.currentState || 'active';

// Contadores de agrupación por categoría mientras la app está en segundo plano
const backgroundGroupCounts: Record<string, number> = {};

const isForeground = (): boolean => {
  if (Platform.OS === 'web') {
    if (typeof document !== 'undefined' && 'visibilityState' in document) {
      return document.visibilityState === 'visible';
    }
    return true;
  }
  return currentAppState === 'active';
};

if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (nextState: AppStateStatus) => {
    const wasBackground = currentAppState !== 'active';
    currentAppState = nextState;
    if (wasBackground && nextState === 'active') {
      // Al volver al primer plano, reiniciar contadores de agrupación acumulados
      Object.keys(backgroundGroupCounts).forEach((k) => delete backgroundGroupCounts[k]);
      // Limpiar bandeja de notificaciones ya vistas al regresar a la app
      if (Notifications?.dismissAllNotificationsAsync) {
        Notifications.dismissAllNotificationsAsync().catch(() => {});
      }
    }
  });

  try {
    Notifications = require('expo-notifications');
    Constants = require('expo-constants');

    // En PRIMER PLANO: NO mostrar notificación heads-up nativa encima de la pantalla (evita doble banner y parpadeo).
    // En SEGUNDO PLANO: Android/iOS muestran la notificación nativa del sistema normalmente.
    Notifications.setNotificationHandler({
      handleNotification: async () => {
        const foreground = isForeground();
        if (foreground) {
          return {
            shouldShowAlert: false,
            shouldPlaySound: false,
            shouldSetBadge: false,
          };
        }
        return {
          shouldShowAlert: true,
          shouldPlaySound: soundNotification.isSoundEnabled(),
          shouldSetBadge: true,
          priority: Notifications.AndroidNotificationPriority.HIGH,
        };
      },
    });
  } catch (err) {
    console.warn('expo-notifications no disponible:', err);
  }
}

export interface SystemNotificationOptions {
  title: string;
  body: string;
  data?: Record<string, any>;
  sound?: boolean;
  channelType?: 'MESSAGES' | 'ALERTS';
  soundType?: 'CHIME' | 'MESSAGE' | 'NONE';
  /**
   * Clave estable de agrupación para reemplazar/agrupar notificaciones de la misma categoría
   * (ej. 'domy_new_orders', 'chat_<orderId>', 'bids_<orderId>') en vez de apilar decenas.
   */
  groupKey?: string;
  /**
   * Plantilla opcional cuando llegan varias notificaciones agrupadas en segundo plano.
   * Recibe el contador acumulado (count >= 2).
   */
  groupedTitle?: (count: number) => string;
}

let lastForegroundSoundTime = 0;

export const notificationService = {
  initialized: false,
  permissionGranted: false,

  isAppInForeground(): boolean {
    return isForeground();
  },

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    if (Platform.OS === 'android' && Notifications) {
      try {
        // Canal 1: Mensajes de Chat (sin enableLights para evitar parpadeo de pantalla/borde en Android)
        await Notifications.setNotificationChannelAsync('domy_messages', {
          name: 'Mensajes de Chat',
          description: 'Notificaciones de mensajes de clientes y conductores en tiempo real',
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 200, 100, 200],
          sound: 'default',
          enableVibrate: true,
          enableLights: false,
          lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
          showBadge: true,
        });

        // Canal 2: Alertas de Servicios y Estado de Viaje
        await Notifications.setNotificationChannelAsync('domy_alerts', {
          name: 'Alertas de Servicios DOMY',
          description: 'Nuevos pedidos, asignaciones, llegadas de conductor y cancelaciones',
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 220, 120, 220],
          sound: 'default',
          enableVibrate: true,
          enableLights: false,
          lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
          showBadge: true,
        });
      } catch (err) {
        console.warn('Error configurando canales de notificaciones Android:', err);
      }
    }

    // Solicitar permisos nativos si el usuario aún no ha decidido
    try {
      if (Platform.OS !== 'web' && Notifications) {
        const { status: existing } = await Notifications.getPermissionsAsync();
        let finalStatus = existing;
        if (existing !== 'granted') {
          const requested = await Notifications.requestPermissionsAsync();
          finalStatus = requested.status;
        }
        this.permissionGranted = finalStatus === 'granted';
      } else if (Platform.OS === 'web' && typeof window !== 'undefined' && 'Notification' in window) {
        if (Notification.permission === 'default') {
          Notification.requestPermission()
            .then((perm) => {
              this.permissionGranted = perm === 'granted';
            })
            .catch(() => {});
        } else {
          this.permissionGranted = Notification.permission === 'granted';
        }
      }
    } catch {
      // Ignorar errores de permisos
    }
  },

  /**
   * Registra el Expo Push Token en el backend para recibir notificaciones nativas
   * incluso cuando la app está completamente minimizada o cerrada (FCM / APNs).
   */
  async registerPushToken(): Promise<string | null> {
    if (Platform.OS === 'web' || !Notifications) return null;

    try {
      await this.init();
      if (!this.permissionGranted) return null;

      const projectId =
        Constants?.default?.expoConfig?.extra?.eas?.projectId ||
        Constants?.expoConfig?.extra?.eas?.projectId ||
        Constants?.default?.easConfig?.projectId ||
        Constants?.easConfig?.projectId;

      if (!projectId) {
        // Sin projectId configurado aún: no fallar ni molestar al usuario
        return null;
      }

      const tokenResult = await Notifications.getExpoPushTokenAsync({ projectId });
      const pushToken = tokenResult?.data;
      if (pushToken) {
        appStorage.setItem('expo_push_token', pushToken);
        await api.post('/api/auth/push-token', { pushToken }).catch(() => {});
        return pushToken;
      }
    } catch (err) {
      console.warn('No se pudo registrar push token remoto (modo local activo):', err);
    }
    return null;
  },

  async clearPushToken(): Promise<void> {
    if (Platform.OS === 'web') return;
    try {
      appStorage.removeItem('expo_push_token');
      await api.post('/api/auth/push-token', { pushToken: null }).catch(() => {});
    } catch {
      // Ignorar al cerrar sesión
    }
  },

  /**
   * Reproduce alerta sonora/háptica suave en primer plano con debouncing (nunca doble vibración).
   */
  playForegroundFeedback(soundType: 'CHIME' | 'MESSAGE' | 'NONE' = 'CHIME'): void {
    if (soundType === 'NONE' || !soundNotification.isSoundEnabled()) return;

    const now = Date.now();
    if (now - lastForegroundSoundTime < 1400) return;
    lastForegroundSoundTime = now;

    if (soundType === 'MESSAGE') {
      soundNotification.playMessageTone();
    } else {
      soundNotification.playChime();
    }
  },

  /**
   * Regla inteligente primer plano vs segundo plano:
   * - Primer plano: reproduce tono/vibración suave una sola vez (la UI muestra el NotificationBanner).
   *   NO lanza alerta nativa del sistema encima de la app → elimina por completo el parpadeo.
   * - Segundo plano (si el usuario habilitó permiso): dispara notificación nativa del SO agrupada por `groupKey`
   *   (reemplazando la anterior del mismo grupo para no acumular 100 alertas).
   */
  async showSystemNotification(options: SystemNotificationOptions): Promise<void> {
    const soundEnabled = soundNotification.isSoundEnabled();
    const isMessage = options.channelType === 'MESSAGES' || options.soundType === 'MESSAGE';
    const resolvedSoundType =
      options.sound === false ? 'NONE' : options.soundType || (isMessage ? 'MESSAGE' : 'CHIME');

    // 1. Si la app está en PRIMER PLANO: solo feedback suave in-app, cero notificación nativa duplicada
    if (isForeground()) {
      this.playForegroundFeedback(resolvedSoundType);
      return;
    }

    const channelId = isMessage ? 'domy_messages' : 'domy_alerts';
    const groupKey = options.groupKey || (options.data?.orderId ? `order_${options.data.orderId}` : channelId);

    // Agrupar contador en segundo plano para evitar avalancha de alertas
    backgroundGroupCounts[groupKey] = (backgroundGroupCounts[groupKey] || 0) + 1;
    const count = backgroundGroupCounts[groupKey];
    const finalTitle =
      count > 1 && options.groupedTitle
        ? options.groupedTitle(count)
        : count > 1
        ? `${options.title} (${count})`
        : options.title;

    // 2. Notificación Nativa en Móvil (solo en segundo plano y si el usuario habilitó permisos)
    if (Platform.OS !== 'web' && Notifications) {
      try {
        await this.init();
        if (!this.permissionGranted) {
          // Re-verificar permiso real en caso de que el usuario lo haya aceptado después de init()
          const { status } = await Notifications.getPermissionsAsync();
          this.permissionGranted = status === 'granted';
          if (!this.permissionGranted) return;
        }

        // Reemplazar notificación previa del mismo grupo (identifier estable) para no apilar decenas
        await Notifications.scheduleNotificationAsync({
          identifier: groupKey,
          content: {
            title: finalTitle,
            body: options.body,
            data: { ...(options.data || {}), groupKey, count },
            sound: soundEnabled && options.sound !== false ? 'default' : undefined,
            priority: Notifications.AndroidNotificationPriority.HIGH,
            channelId,
          },
          trigger: null,
        });
      } catch (err) {
        console.warn('Error enviando notificación móvil nativa:', err);
      }
      return;
    }

    // 3. Notificación en Web (solo cuando la pestaña está en segundo plano)
    if (Platform.OS === 'web' && typeof window !== 'undefined' && 'Notification' in window) {
      try {
        if (Notification.permission === 'granted') {
          const origin = window.location.origin || '';
          new Notification(finalTitle, {
            body: options.body,
            icon: `${origin}/icon-192.png`,
            badge: `${origin}/badge.png`,
            data: options.data || {},
            tag: groupKey,
            renotify: true,
          } as any);
        }
      } catch {
        // Fallback silencioso
      }
    }
  },
};
