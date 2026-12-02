import { db } from '../config/database';

export interface PushNotificationPayload {
  title: string;
  body: string;
  channelId?: 'domy_messages' | 'domy_alerts';
  data?: Record<string, unknown>;
  /**
   * Tiempo de vida en segundos en FCM/APNs.
   * Evita que notificaciones viejas (ej. pedidos expirados) inunden el celular horas después.
   */
  ttl?: number;
  priority?: 'default' | 'normal' | 'high';
}

interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  sound?: 'default' | null;
  channelId?: string;
  data?: Record<string, unknown>;
  ttl?: number;
  priority?: 'default' | 'normal' | 'high';
}

const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';

const isValidExpoPushToken = (token: unknown): token is string => {
  return (
    typeof token === 'string' &&
    (token.startsWith('ExponentPushToken[') || token.startsWith('ExpoPushToken['))
  );
};

async function dispatchExpoMessages(messages: ExpoPushMessage[]): Promise<void> {
  if (messages.length === 0) return;

  // Expo Push API acepta hasta 100 mensajes por lote
  const chunkSize = 100;
  for (let i = 0; i < messages.length; i += chunkSize) {
    const chunk = messages.slice(i, i + chunkSize);
    try {
      const response = await fetch(EXPO_PUSH_ENDPOINT, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'gzip, deflate',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(chunk),
      });

      if (!response.ok) {
        console.warn(`⚠️ Expo Push API respondió HTTP ${response.status}`);
        continue;
      }

      const json = (await response.json()) as { data?: Array<{ status: string; details?: { error?: string } }> };
      if (Array.isArray(json.data)) {
        const invalidTokens: string[] = [];
        json.data.forEach((ticket, idx) => {
          if (ticket.status === 'error' && ticket.details?.error === 'DeviceNotRegistered') {
            invalidTokens.push(chunk[idx].to);
          }
        });
        if (invalidTokens.length > 0) {
          db.query(
            `UPDATE users SET expo_push_token = NULL WHERE expo_push_token = ANY($1::text[])`,
            [invalidTokens]
          ).catch(() => {});
        }
      }
    } catch (err) {
      console.warn('⚠️ Error despachando Expo Push:', err instanceof Error ? err.message : err);
    }
  }
}

export const pushNotificationService = {
  async sendToUser(userId: string | null | undefined, payload: PushNotificationPayload): Promise<void> {
    if (!userId) return;
    try {
      const res = await db.query<{ expoPushToken: string | null }>(
        `SELECT expo_push_token as "expoPushToken" FROM users WHERE id = $1`,
        [userId]
      );
      const token = res.rows[0]?.expoPushToken;
      if (!isValidExpoPushToken(token)) return;

      await dispatchExpoMessages([
        {
          to: token,
          title: payload.title,
          body: payload.body,
          sound: 'default',
          channelId: payload.channelId || 'domy_alerts',
          data: payload.data || {},
          ttl: payload.ttl ?? 1800,
          priority: payload.priority || 'high',
        },
      ]);
    } catch {
      // No bloquear operaciones principales por fallas de red push
    }
  },

  async sendNewOrderToNearbyCouriers(order: {
    id: string;
    serviceType: string;
    originAddress: string;
    originPoint: { latitude: number; longitude: number };
    offeredPrice: number;
  }): Promise<void> {
    try {
      // Notificar a conductores activos con push token dentro de 25 km (o sin ubicación aún registrada)
      const res = await db.query<{ expoPushToken: string }>(
        `SELECT u.expo_push_token as "expoPushToken"
         FROM users u
         JOIN courier_profiles cp ON u.id = cp.user_id
         WHERE u.role = 'COURIER'
           AND u.status = 'ACTIVE'
           AND cp.is_online = TRUE
           AND u.expo_push_token IS NOT NULL
           AND (
             cp.current_location IS NULL
             OR ST_DWithin(
               cp.current_location::geography,
               ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
               25000
             )
           )
         LIMIT 200`,
        [order.originPoint.longitude, order.originPoint.latitude]
      );

      const tokens = res.rows
        .map((r) => r.expoPushToken)
        .filter((t): t is string => isValidExpoPushToken(t));

      if (tokens.length === 0) return;

      const serviceLabel =
        order.serviceType === 'ERRAND'
          ? 'Mandado'
          : order.serviceType === 'TRANSPORT'
          ? 'Transporte'
          : 'Domicilio';
      const formattedPrice = Number(order.offeredPrice || 0).toLocaleString('es-CO');

      const messages: ExpoPushMessage[] = tokens.map((to) => ({
        to,
        title: '🔔 Nuevo servicio disponible',
        body: `${serviceLabel} en ${order.originAddress || 'tu zona'} • $${formattedPrice} COP`,
        sound: 'default',
        channelId: 'domy_alerts',
        // TTL corto (5 min): si el conductor abre el celular horas después, no le llueven pedidos viejos
        ttl: 300,
        priority: 'high',
        data: {
          type: 'NEW_ORDER',
          orderId: order.id,
          groupKey: 'domy_new_orders',
        },
      }));

      await dispatchExpoMessages(messages);
    } catch {
      // Fallo silencioso para no impactar la creación del pedido
    }
  },
};
