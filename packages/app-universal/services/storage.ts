import { Platform } from 'react-native';

let AsyncStorage: any = null;
if (Platform.OS !== 'web') {
  try {
    const mod = require('@react-native-async-storage/async-storage');
    AsyncStorage = mod?.default || mod;
  } catch {
    AsyncStorage = null;
  }
}

const PERSISTED_KEYS = [
  'auth_token',
  'auth_user',
  'courier_profile',
  'active_order_ids',
  'last_known_location',
  'last_detected_city',
  'gps_permission_granted',
  'domy_sound_enabled',
  'expo_push_token',
  'courier_is_online',
  'seen_order_ids',
];

const memoryStore: Record<string, string> = {};
let hydratePromise: Promise<void> | null = null;

export const appStorage = {
  /**
   * Hidrata la caché síncrona en memoria desde AsyncStorage en dispositivos móviles (Android/iOS).
   * Garantiza persistencia de sesión, ubicación y órdenes activas tras reiniciar o despertar en segundo plano.
   */
  async hydrate(): Promise<void> {
    if (Platform.OS === 'web' || !AsyncStorage) return;
    if (hydratePromise) return hydratePromise;

    hydratePromise = (async () => {
      try {
        const pairs = await AsyncStorage.multiGet(PERSISTED_KEYS);
        if (Array.isArray(pairs)) {
          for (const [key, val] of pairs) {
            if (typeof val === 'string') {
              memoryStore[key] = val;
            }
          }
        }
      } catch (err) {
        console.warn('Error hidratando almacenamiento persistente:', err);
      }
    })();

    return hydratePromise;
  },

  getItem(key: string): string | null {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return memoryStore[key] || null;
      }
    }
    return memoryStore[key] ?? null;
  },

  /**
   * Lectura directa asíncrona desde disco nativo (crítico para tareas en segundo plano headless de TaskManager).
   */
  async getItemAsync(key: string): Promise<string | null> {
    const mem = this.getItem(key);
    if (mem !== null) return mem;

    if (Platform.OS !== 'web' && AsyncStorage) {
      try {
        const val = await AsyncStorage.getItem(key);
        if (typeof val === 'string') {
          memoryStore[key] = val;
          return val;
        }
      } catch {
        // Fallback a memoria
      }
    }
    return null;
  },

  setItem(key: string, value: string): void {
    memoryStore[key] = value;

    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        // Fallback memoria si almacenamiento está bloqueado
      }
      return;
    }

    if (AsyncStorage) {
      AsyncStorage.setItem(key, value).catch(() => {});
    }
  },

  removeItem(key: string): void {
    delete memoryStore[key];

    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.removeItem(key);
      } catch {
        // Fallback
      }
      return;
    }

    if (AsyncStorage) {
      AsyncStorage.removeItem(key).catch(() => {});
    }
  },

  getJSON<T>(key: string): T | null {
    const val = this.getItem(key);
    if (!val) return null;
    try {
      return JSON.parse(val) as T;
    } catch {
      return null;
    }
  },

  async getJSONAsync<T>(key: string): Promise<T | null> {
    const val = await this.getItemAsync(key);
    if (!val) return null;
    try {
      return JSON.parse(val) as T;
    } catch {
      return null;
    }
  },

  setJSON(key: string, value: unknown): void {
    try {
      this.setItem(key, JSON.stringify(value));
    } catch (e) {
      console.warn('Error guardando en appStorage:', e);
    }
  },
};
