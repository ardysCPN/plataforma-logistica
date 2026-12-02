import { Server as SocketIOServer, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { db } from '../config/database';
import { chatService } from '../modules/chat/chat.service';
import { pushNotificationService } from '../services/pushNotification.service';
import { AuthUser } from '../middlewares/auth';
import {
  SOCKET_EVENTS,
  SocketLocationUpdatePayload,
  SocketChatSendPayload,
  SocketOrderNewAvailablePayload,
  SocketCorridorAlertPayload,
  SocketBidReceivedPayload,
  SocketBidCounterClientPayload,
  SocketOrderAssignedPayload,
  SocketOrderStatusChangePayload,
  SocketCourierNearbyMovedPayload,
} from '@plataforma/shared';

export interface AuthenticatedSocket extends Socket {
  user?: AuthUser;
}

let ioInstance: SocketIOServer | null = null;
const lastNearbyBroadcastAt = new Map<string, number>();

export const initSocketManager = (io: SocketIOServer) => {
  ioInstance = io;

  // Middleware de Autenticación para Handshake de Sockets
  io.use((socket: AuthenticatedSocket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.replace('Bearer ', '');
    if (!token) {
      // Permitir conexión pública o invitada si fuera necesario, o rechazar
      return next();
    }

    try {
      const decoded = jwt.verify(token, env.JWT_SECRET) as AuthUser;
      socket.user = decoded;
      next();
    } catch {
      next(new Error('Token de socket inválido o expirado'));
    }
  });

  io.on('connection', async (socket: AuthenticatedSocket) => {
    const user = socket.user;
    if (user) {
      // Unirse a sala personal y sala de rol
      socket.join(`user:${user.id}`);
      socket.join(`role:${user.role}`);

      if (user.role === 'COURIER') {
        try {
          const profRes = await db.query<{ isOnline: boolean }>(
            `SELECT is_online as "isOnline" FROM courier_profiles WHERE user_id = $1`,
            [user.id]
          );
          const isOnline = profRes.rows[0]?.isOnline ?? true;
          if (isOnline) {
            socket.join('couriers:available');
          } else {
            socket.leave('couriers:available');
          }
          socket.emit(SOCKET_EVENTS.COURIER_AVAILABILITY_UPDATED, { isOnline });
        } catch {
          socket.join('couriers:available');
        }
      }
    }

    // Cambio de disponibilidad del conductor en tiempo real (Disponible / No disponible)
    socket.on(SOCKET_EVENTS.COURIER_AVAILABILITY, async (payload: { isOnline?: boolean }) => {
      if (!user || user.role !== 'COURIER') return;
      const isOnline = Boolean(payload?.isOnline);
      try {
        await db.query(
          `UPDATE courier_profiles SET is_online = $1, last_ping_at = NOW() WHERE user_id = $2`,
          [isOnline, user.id]
        );
        await socketEvents.syncCourierAvailability(user.id, isOnline);
      } catch (err) {
        console.error('Error actualizando disponibilidad del conductor:', err);
      }
    });

    // Unirse a sala específica de una orden activa
    socket.on('order:join', (orderId: string) => {
      socket.join(`order:${orderId}`);
    });

    socket.on('order:leave', (orderId: string) => {
      socket.leave(`order:${orderId}`);
    });

    // Actualización de ubicación GPS desde el APK del conductor (Foreground Service)
    socket.on(SOCKET_EVENTS.LOCATION_UPDATE, async (payload: SocketLocationUpdatePayload) => {
      if (!user || user.role !== 'COURIER') return;

      try {
        const profRes = await db.query<{ isOnline: boolean; vehicleType: string; fullName: string }>(
          `UPDATE courier_profiles cp
           SET current_location = ST_SetSRID(ST_MakePoint($1, $2), 4326),
               current_bearing = $3,
               last_ping_at = NOW()
           FROM users u
           WHERE cp.user_id = $4 AND u.id = cp.user_id
           RETURNING cp.is_online as "isOnline", cp.vehicle_type as "vehicleType", u.full_name as "fullName"`,
          [payload.longitude, payload.latitude, payload.bearing || 0, user.id]
        );

        const prof = profRes.rows[0];
        if (prof?.isOnline) {
          socketEvents.emitCourierNearbyMoved({
            id: user.id,
            fullName: prof.fullName,
            vehicleType: (prof.vehicleType as any) || 'MOTO',
            latitude: payload.latitude,
            longitude: payload.longitude,
            bearing: payload.bearing || 0,
          });
        }

        // Consultar órdenes activas asignadas a este conductor en la BD para garantizar emisión continua
        const ordersRes = await db.query(
          `SELECT id, client_id as "clientId"
           FROM service_orders
           WHERE courier_id = $1
             AND status IN ('ACCEPTED', 'ARRIVED_AT_ORIGIN', 'PURCHASING', 'PICKED_UP', 'IN_TRANSIT')`,
          [user.id]
        );

        const orderIds = new Set<string>(ordersRes.rows.map((r: any) => r.id));
        if (payload.activeOrderIds && Array.isArray(payload.activeOrderIds)) {
          payload.activeOrderIds.forEach((id: string) => orderIds.add(id));
        }

        for (const orderId of orderIds) {
          const clientRow = ordersRes.rows.find((r: any) => r.id === orderId);
          socketEvents.emitLocationFeed(
            orderId,
            {
              orderId,
              latitude: payload.latitude,
              longitude: payload.longitude,
              bearing: payload.bearing || 0,
            },
            clientRow?.clientId
          );
        }
      } catch (err) {
        console.error('Error al actualizar posición GPS de conductor:', err);
      }
    });

    // Mensajería de chat en tiempo real (con confirmación ack instantánea)
    socket.on(
      SOCKET_EVENTS.CHAT_SEND,
      async (payload: SocketChatSendPayload, ack?: (res: { ok: boolean; message?: any; error?: string }) => void) => {
        if (!user) {
          ack?.({ ok: false, error: 'Socket no autenticado' });
          return;
        }

        try {
          const savedMessage = await chatService.saveMessage(user.id, payload);
          socketEvents.emitChatReceive(savedMessage);
          ack?.({ ok: true, message: savedMessage });
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : 'Error al enviar mensaje';
          socket.emit('error', {
            event: SOCKET_EVENTS.CHAT_SEND,
            message: errorMsg,
          });
          ack?.({ ok: false, error: errorMsg });
        }
      }
    );

    // Indicador de escritura en tiempo real ("escribiendo...")
    socket.on(SOCKET_EVENTS.CHAT_TYPING, async (payload: { orderId: string; isTyping: boolean }) => {
      if (!user || !payload?.orderId) return;
      try {
        const orderRes = await db.query(
          `SELECT client_id as "clientId", courier_id as "courierId" FROM service_orders WHERE id = $1`,
          [payload.orderId]
        );
        if (orderRes.rows.length > 0) {
          const order = orderRes.rows[0];
          const recipientId = user.id === order.clientId ? order.courierId : order.clientId;
          socketEvents.emitChatTyping(
            payload.orderId,
            {
              orderId: payload.orderId,
              senderId: user.id,
              senderRole: user.role,
              isTyping: Boolean(payload.isTyping),
            },
            recipientId
          );
        }
      } catch {
        // Ignorar fallos de escritura
      }
    });

    socket.on('disconnect', () => {
      // No cambiar is_online a FALSE automáticamente en desconexiones temporales de red o pantalla bloqueada:
      // el conductor permanece disponible hasta que cambie su estado manualmente o cierre sesión.
      if (user && user.role === 'COURIER') {
        db.query(`UPDATE courier_profiles SET last_ping_at = NOW() WHERE user_id = $1`, [user.id]).catch(() => {});
      }
    });
  });
};

// Emisores Helper para uso desde los servicios
export const socketEvents = {
  async syncCourierAvailability(courierId: string, isOnline: boolean) {
    if (!ioInstance) return;
    try {
      const sockets = await ioInstance.in(`user:${courierId}`).fetchSockets();
      for (const s of sockets) {
        if (isOnline) {
          s.join('couriers:available');
        } else {
          s.leave('couriers:available');
        }
      }
      ioInstance.to(`user:${courierId}`).emit(SOCKET_EVENTS.COURIER_AVAILABILITY_UPDATED, { isOnline });
      if (!isOnline) {
        ioInstance.to('role:CLIENT').emit(SOCKET_EVENTS.COURIER_NEARBY_OFFLINE, { courierId });
      }
    } catch {
      // Ignorar errores de sincronización
    }
  },

  emitCourierNearbyMoved(payload: SocketCourierNearbyMovedPayload) {
    if (!ioInstance) return;
    const now = Date.now();
    const last = lastNearbyBroadcastAt.get(payload.id) || 0;
    if (now - last < 2500) return;
    lastNearbyBroadcastAt.set(payload.id, now);
    ioInstance.to('role:CLIENT').emit(SOCKET_EVENTS.COURIER_NEARBY_MOVED, payload);
  },

  emitCourierNearbyOffline(courierId: string) {
    if (!ioInstance) return;
    ioInstance.to('role:CLIENT').emit(SOCKET_EVENTS.COURIER_NEARBY_OFFLINE, { courierId });
  },
  emitLocationFeed(
    orderId: string,
    payload: { orderId: string; latitude: number; longitude: number; bearing?: number },
    clientId?: string
  ) {
    if (ioInstance) {
      let broadcaster = ioInstance.to(`order:${orderId}`);
      if (clientId) broadcaster = broadcaster.to(`user:${clientId}`);
      broadcaster.emit(SOCKET_EVENTS.LOCATION_CLIENT_FEED, payload);
    }
  },

  emitChatReceive(message: any) {
    if (ioInstance && message) {
      let broadcaster = ioInstance.to(`order:${message.orderId}`).to(`user:${message.senderId}`);
      if (message.recipientId) {
        broadcaster = broadcaster.to(`user:${message.recipientId}`);
      }
      broadcaster.emit(SOCKET_EVENTS.CHAT_RECEIVE, message);
    }
    if (message?.recipientId && message.recipientId !== message.senderId) {
      pushNotificationService
        .sendToUser(message.recipientId, {
          title: `💬 Mensaje de ${message.senderName || 'DOMY'}`,
          body: String(message.content || 'Nuevo mensaje recibido').slice(0, 140),
          channelId: 'domy_messages',
          ttl: 3600,
          data: {
            type: 'CHAT',
            orderId: message.orderId,
            groupKey: `chat_${message.orderId}`,
          },
        })
        .catch(() => {});
    }
  },

  emitChatTyping(
    orderId: string,
    payload: { orderId: string; senderId: string; senderRole?: string; isTyping: boolean },
    recipientId?: string
  ) {
    if (ioInstance) {
      let broadcaster = ioInstance.to(`order:${orderId}`);
      if (recipientId) broadcaster = broadcaster.to(`user:${recipientId}`);
      broadcaster.emit(SOCKET_EVENTS.CHAT_TYPING, payload);
    }
  },

  emitNewOrderAvailable(payload: SocketOrderNewAvailablePayload) {
    if (ioInstance) {
      // Solo notificar en vivo a los conductores marcados como DISPONIBLES
      ioInstance.to('couriers:available').emit(SOCKET_EVENTS.ORDER_NEW_AVAILABLE, payload);
    }
  },

  emitCorridorAlert(courierId: string, payload: SocketCorridorAlertPayload) {
    if (ioInstance) {
      ioInstance.to(`user:${courierId}`).emit(SOCKET_EVENTS.ORDER_CORRIDOR_ALERT, payload);
    }
  },

  emitBidReceived(clientId: string, payload: SocketBidReceivedPayload) {
    if (ioInstance) {
      ioInstance.to(`user:${clientId}`).emit(SOCKET_EVENTS.BID_RECEIVED, payload);
    }
  },

  emitBidCounterClient(courierId: string, orderId: string, payload: SocketBidCounterClientPayload) {
    if (ioInstance) {
      ioInstance
        .to(`user:${courierId}`)
        .to(`order:${orderId}`)
        .emit(SOCKET_EVENTS.BID_COUNTER_CLIENT, payload);
    }
  },

  emitOrderAssigned(orderId: string, payload: SocketOrderAssignedPayload) {
    if (ioInstance) {
      // Encadenar salas en un solo .emit() para que Socket.IO dedupliche y no dispare doble evento al conductor/cliente
      ioInstance
        .to(`order:${orderId}`)
        .to(`user:${payload.courier.id}`)
        .to(`user:${payload.client.id}`)
        .emit(SOCKET_EVENTS.ORDER_ASSIGNED, payload);

      // Notificar de inmediato a todos los conductores que la orden fue tomada
      // para que desaparezca de su lista de disponibles
      ioInstance.to('role:COURIER').emit(SOCKET_EVENTS.ORDER_TAKEN, {
        orderId,
        courierId: payload.courier.id,
        message: 'El pedido fue tomado por otro conductor',
      });
    }
  },

  emitOrderStatusChange(
    orderId: string,
    payload: SocketOrderStatusChangePayload,
    clientId?: string,
    courierId?: string
  ) {
    if (ioInstance) {
      let broadcaster = ioInstance.to(`order:${orderId}`);
      if (clientId) broadcaster = broadcaster.to(`user:${clientId}`);
      if (courierId) broadcaster = broadcaster.to(`user:${courierId}`);
      broadcaster.emit(SOCKET_EVENTS.ORDER_STATUS_CHANGE, payload);
    }
  },

  emitOrderCompleted(
    orderId: string,
    payload: unknown,
    clientId?: string,
    courierId?: string
  ) {
    if (ioInstance) {
      let broadcaster = ioInstance.to(`order:${orderId}`);
      if (clientId) broadcaster = broadcaster.to(`user:${clientId}`);
      if (courierId) broadcaster = broadcaster.to(`user:${courierId}`);
      broadcaster.emit(SOCKET_EVENTS.ORDER_COMPLETED, payload);
    }
  },

  emitOrderCancelled(orderId: string, reason?: string) {
    if (ioInstance) {
      const cancelPayload = {
        orderId,
        reason: reason || 'El cliente ha cancelado la solicitud',
      };
      ioInstance.to('role:COURIER').emit(SOCKET_EVENTS.ORDER_CANCELLED, cancelPayload);
      ioInstance.to(`order:${orderId}`).emit(SOCKET_EVENTS.ORDER_CANCELLED, cancelPayload);
    }
  },
};
