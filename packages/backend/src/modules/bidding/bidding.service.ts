import { db } from '../../config/database';
import { CreateBidInput, AcceptBidInput, ClientCounterBidInput, OrderBid } from '@plataforma/shared';
import { socketEvents } from '../../sockets/socket.manager';
import { pushNotificationService } from '../../services/pushNotification.service';

const MAX_NEGATIVE_WALLET_BALANCE = -4000;
const PLATFORM_COMMISSION_RATE = 0.1;

function validateCourierWalletBalance(currentBalance: number, offerAmount: number): void {
  const estimatedCommission = Math.round(Number(offerAmount || 0) * PLATFORM_COMMISSION_RATE);
  const projectedBalance = currentBalance - estimatedCommission;
  if (currentBalance < MAX_NEGATIVE_WALLET_BALANCE || projectedBalance < MAX_NEGATIVE_WALLET_BALANCE) {
    throw new Error(
      `Saldo insuficiente en tu billetera ($${currentBalance.toLocaleString('es-CO')} COP). ` +
        `Puedes tener un saldo negativo máximo de -$4.000 COP y la comisión estimada de esta oferta ($${estimatedCommission.toLocaleString('es-CO')} COP) supera ese límite. Recarga tu billetera para continuar.`
    );
  }
}

export const biddingService = {
  async submitBid(courierId: string, input: CreateBidInput) {
    // 1. Validar que el conductor exista y no esté suspendido/bloqueado
    const courierRes = await db.query(
      `SELECT u.full_name as "fullName", u.status, u.wallet_balance as "walletBalance",
              u.rating_avg as "ratingAvg", u.avatar_url as "avatarUrl", cp.vehicle_type as "vehicleType",
              cp.vehicle_plate as "vehiclePlate", cp.vehicle_model as "vehicleModel",
              cp.vehicle_color as "vehicleColor", cp.active_orders_count as "activeOrdersCount"
       FROM users u
       JOIN courier_profiles cp ON u.id = cp.user_id
       WHERE u.id = $1`,
      [courierId]
    );

    if (courierRes.rows.length === 0) {
      throw new Error('Perfil de conductor no encontrado');
    }

    const courier = courierRes.rows[0];
    if (courier.status === 'BLOCKED' || courier.status === 'SUSPENDED') {
      throw new Error('Tu cuenta no está activa para ofertar');
    }

    // Validar saldo mínimo del conductor (permite saldo negativo máximo de -$4.000 COP incluyendo comisión estimada)
    validateCourierWalletBalance(Number(courier.walletBalance || 0), Number(input.bidAmount || 0));

    if (Number(courier.activeOrdersCount) >= 3) {
      throw new Error('Has alcanzado el límite máximo de 3 pedidos activos simultáneos.');
    }

    // 2. Validar que la orden esté en estado SEARCHING
    const orderRes = await db.query(
      `SELECT id, client_id as "clientId", status, service_type as "serviceType" FROM service_orders WHERE id = $1`,
      [input.orderId]
    );

    if (orderRes.rows.length === 0) {
      throw new Error('Orden no encontrada');
    }

    if (orderRes.rows[0].status !== 'SEARCHING') {
      throw new Error('La orden ya no está disponible para recibir ofertas');
    }

    // 3. Insertar o MODIFICAR la oferta existente del conductor para esta orden (permite negociar/ajustar tarifa)
    const existingBidRes = await db.query(
      `SELECT id FROM order_bids WHERE order_id = $1 AND courier_id = $2 AND status = 'PENDING' LIMIT 1`,
      [input.orderId, courierId]
    );

    let newBid: any;
    let isUpdate = false;

    if (existingBidRes.rows.length > 0) {
      isUpdate = true;
      const updateRes = await db.query(
        `UPDATE order_bids
         SET bid_amount = $1,
             eta_minutes = COALESCE($2, eta_minutes),
             last_offered_by = 'COURIER',
             updated_at = NOW()
         WHERE id = $3
         RETURNING id, order_id as "orderId", courier_id as "courierId",
                   bid_amount as "bidAmount", eta_minutes as "etaMinutes",
                   status, last_offered_by as "lastOfferedBy",
                   created_at as "createdAt", updated_at as "updatedAt"`,
        [input.bidAmount, input.etaMinutes || 10, existingBidRes.rows[0].id]
      );
      newBid = updateRes.rows[0];
    } else {
      const insertRes = await db.query(
        `INSERT INTO order_bids (order_id, courier_id, bid_amount, eta_minutes, status, last_offered_by, updated_at)
         VALUES ($1, $2, $3, $4, 'PENDING', 'COURIER', NOW())
         RETURNING id, order_id as "orderId", courier_id as "courierId",
                   bid_amount as "bidAmount", eta_minutes as "etaMinutes",
                   status, last_offered_by as "lastOfferedBy",
                   created_at as "createdAt", updated_at as "updatedAt"`,
        [input.orderId, courierId, input.bidAmount, input.etaMinutes || 10]
      );
      newBid = insertRes.rows[0];
    }

    // Emitir Socket en vivo directamente al cliente que publicó la orden
    socketEvents.emitBidReceived(orderRes.rows[0].clientId, {
      bidId: newBid.id,
      orderId: input.orderId,
      courierId,
      courierName: courier.fullName,
      courierRating: Number(courier.ratingAvg || 5.0),
      courierAvatarUrl: courier.avatarUrl || null,
      vehicleType: courier.vehicleType,
      vehiclePlate: courier.vehiclePlate,
      vehicleModel: courier.vehicleModel || null,
      vehicleColor: courier.vehicleColor || null,
      bidAmount: Number(input.bidAmount),
      etaMinutes: input.etaMinutes || 10,
      lastOfferedBy: 'COURIER',
      isUpdate,
      createdAt: newBid.createdAt,
      updatedAt: newBid.updatedAt || new Date().toISOString(),
    });

    pushNotificationService
      .sendToUser(orderRes.rows[0].clientId, {
        title: isUpdate ? '🔄 ¡Conductor actualizó su oferta!' : '💰 ¡Nueva oferta de conductor!',
        body: `${courier.fullName} ofrece $${Number(input.bidAmount || 0).toLocaleString('es-CO')} COP`,
        channelId: 'domy_alerts',
        ttl: 300,
        data: { type: 'BID_RECEIVED', orderId: input.orderId, groupKey: `bids_${input.orderId}` },
      })
      .catch(() => {});

    return {
      ...newBid,
      bidAmount: Number(newBid.bidAmount),
      isUpdate,
    };
  },

  async counterOfferBidByClient(clientId: string, input: ClientCounterBidInput) {
    // 1. Validar que la orden pertenezca al cliente y siga en SEARCHING
    const orderRes = await db.query(
      `SELECT so.id, so.client_id as "clientId", so.status, u.full_name as "clientName"
       FROM service_orders so
       JOIN users u ON so.client_id = u.id
       WHERE so.id = $1`,
      [input.orderId]
    );

    if (orderRes.rows.length === 0) {
      throw new Error('Orden no encontrada');
    }

    const order = orderRes.rows[0];
    if (order.clientId !== clientId) {
      throw new Error('Solo el cliente dueño de la solicitud puede contraofertar');
    }
    if (order.status !== 'SEARCHING') {
      throw new Error('La orden ya no está abierta para negociación');
    }

    // 2. Validar oferta del conductor
    const bidRes = await db.query(
      `SELECT ob.id, ob.courier_id as "courierId", ob.bid_amount as "bidAmount", ob.eta_minutes as "etaMinutes",
              ob.status, ob.created_at as "createdAt",
              u.full_name as "courierName", u.rating_avg as "courierRating", u.avatar_url as "courierAvatarUrl",
              cp.vehicle_type as "vehicleType", cp.vehicle_plate as "vehiclePlate",
              cp.vehicle_model as "vehicleModel", cp.vehicle_color as "vehicleColor"
       FROM order_bids ob
       JOIN users u ON ob.courier_id = u.id
       JOIN courier_profiles cp ON u.id = cp.user_id
       WHERE ob.id = $1 AND ob.order_id = $2`,
      [input.bidId, input.orderId]
    );

    if (bidRes.rows.length === 0) {
      throw new Error('Oferta no encontrada');
    }

    const bid = bidRes.rows[0];
    if (bid.status !== 'PENDING') {
      throw new Error('Esta oferta ya no está disponible para contraofertar');
    }

    const previousAmount = Number(bid.bidAmount);
    const updatedRes = await db.query(
      `UPDATE order_bids
       SET bid_amount = $1, last_offered_by = 'CLIENT', updated_at = NOW()
       WHERE id = $2
       RETURNING id, order_id as "orderId", courier_id as "courierId", bid_amount as "bidAmount",
                 last_offered_by as "lastOfferedBy", updated_at as "updatedAt"`,
      [input.counterAmount, bid.id]
    );

    const updated = updatedRes.rows[0];
    const updatedAt = updated.updatedAt || new Date().toISOString();

    // Emitir contraoferta en tiempo real directo al conductor
    socketEvents.emitBidCounterClient(bid.courierId, input.orderId, {
      bidId: bid.id,
      orderId: input.orderId,
      courierId: bid.courierId,
      clientId,
      clientName: order.clientName || 'Cliente',
      counterAmount: Number(input.counterAmount),
      previousAmount,
      updatedAt,
    });

    // Sincronizar también en las sesiones del cliente
    socketEvents.emitBidReceived(clientId, {
      bidId: bid.id,
      orderId: input.orderId,
      courierId: bid.courierId,
      courierName: bid.courierName,
      courierRating: Number(bid.courierRating || 5.0),
      courierAvatarUrl: bid.courierAvatarUrl || null,
      vehicleType: bid.vehicleType,
      vehiclePlate: bid.vehiclePlate,
      vehicleModel: bid.vehicleModel || null,
      vehicleColor: bid.vehicleColor || null,
      bidAmount: Number(input.counterAmount),
      etaMinutes: Number(bid.etaMinutes || 10),
      lastOfferedBy: 'CLIENT',
      isUpdate: true,
      createdAt: bid.createdAt,
      updatedAt,
    });

    pushNotificationService
      .sendToUser(bid.courierId, {
        title: '💬 ¡Contraoferta del cliente!',
        body: `${order.clientName || 'El cliente'} te propone $${Number(input.counterAmount).toLocaleString('es-CO')} COP. ¡Acepta o contraoferta!`,
        channelId: 'domy_alerts',
        ttl: 300,
        data: { type: 'BID_COUNTER_CLIENT', orderId: input.orderId, bidId: bid.id, groupKey: `counter_${input.orderId}` },
      })
      .catch(() => {});

    return {
      bidId: bid.id,
      orderId: input.orderId,
      courierId: bid.courierId,
      bidAmount: Number(input.counterAmount),
      lastOfferedBy: 'CLIENT' as const,
      updatedAt,
    };
  },

  async acceptClientCounterByCourier(courierId: string, input: AcceptBidInput) {
    return db.transaction(async (client) => {
      const orderRes = await client.query(
        `SELECT id, client_id as "clientId", status FROM service_orders WHERE id = $1 FOR UPDATE`,
        [input.orderId]
      );

      if (orderRes.rows.length === 0) {
        throw new Error('Orden no encontrada');
      }

      const order = orderRes.rows[0];
      if (order.status !== 'SEARCHING') {
        throw new Error('La orden ya fue asignada o cancelada');
      }

      const bidRes = await client.query(
        `SELECT id, courier_id as "courierId", bid_amount as "bidAmount", status, last_offered_by as "lastOfferedBy"
         FROM order_bids
         WHERE id = $1 AND order_id = $2 FOR UPDATE`,
        [input.bidId, input.orderId]
      );

      if (bidRes.rows.length === 0) {
        throw new Error('Oferta no encontrada');
      }

      const bid = bidRes.rows[0];
      if (bid.courierId !== courierId) {
        throw new Error('Esta oferta no te pertenece');
      }
      if (bid.status !== 'PENDING') {
        throw new Error('La oferta ya no está pendiente');
      }
      if (bid.lastOfferedBy !== 'CLIENT') {
        throw new Error('Debes esperar la respuesta o contraoferta del cliente para aceptar directamente');
      }

      // Validar saldo del conductor antes de adjudicar (máximo -$4.000 COP)
      const walletRes = await client.query<{ walletBalance: string }>(
        `SELECT wallet_balance as "walletBalance" FROM users WHERE id = $1`,
        [courierId]
      );
      validateCourierWalletBalance(Number(walletRes.rows[0]?.walletBalance || 0), Number(bid.bidAmount || 0));

      await client.query(`UPDATE order_bids SET status = 'ACCEPTED', updated_at = NOW() WHERE id = $1`, [bid.id]);
      await client.query(
        `UPDATE order_bids SET status = 'REJECTED', updated_at = NOW() WHERE order_id = $1 AND id != $2`,
        [input.orderId, bid.id]
      );

      await client.query(
        `UPDATE service_orders SET courier_id = $1, agreed_price = $2, status = 'ACCEPTED' WHERE id = $3`,
        [courierId, bid.bidAmount, input.orderId]
      );

      await client.query(
        `UPDATE courier_profiles SET active_orders_count = active_orders_count + 1 WHERE user_id = $1`,
        [courierId]
      );

      const detailsRes = await client.query(
        `SELECT u.full_name as "courierName", u.phone as "courierPhone", u.rating_avg as "ratingAvg",
                u.avatar_url as "courierAvatarUrl", cp.vehicle_type as "vehicleType", cp.vehicle_plate as "vehiclePlate",
                cp.vehicle_model as "vehicleModel", cp.vehicle_color as "vehicleColor",
                uc.full_name as "clientName", uc.phone as "clientPhone"
         FROM users u
         JOIN courier_profiles cp ON u.id = cp.user_id
         CROSS JOIN users uc
         WHERE u.id = $1 AND uc.id = $2`,
        [courierId, order.clientId]
      );
      const details = detailsRes.rows[0] || {};

      const assignedPayload = {
        orderId: input.orderId,
        status: 'ACCEPTED' as const,
        courier: {
          id: courierId,
          fullName: details.courierName || 'Conductor',
          phone: details.courierPhone || '',
          avatarUrl: details.courierAvatarUrl || null,
          vehicleType: details.vehicleType || 'MOTO',
          vehiclePlate: details.vehiclePlate || '',
          vehicleModel: details.vehicleModel || null,
          vehicleColor: details.vehicleColor || null,
          ratingAvg: Number(details.ratingAvg || 5.0),
        },
        client: {
          id: order.clientId,
          fullName: details.clientName || 'Cliente',
          phone: details.clientPhone || '',
        },
        agreedPrice: Number(bid.bidAmount),
      };

      socketEvents.emitOrderAssigned(input.orderId, assignedPayload);
      socketEvents.emitOrderStatusChange(
        input.orderId,
        {
          orderId: input.orderId,
          newStatus: 'ACCEPTED',
          updatedAt: new Date().toISOString(),
        },
        order.clientId,
        courierId
      );

      pushNotificationService
        .sendToUser(order.clientId, {
          title: '🎉 ¡Conductor aceptó tu contraoferta!',
          body: `${details.courierName || 'Tu conductor'} aceptó $${Number(bid.bidAmount).toLocaleString('es-CO')} COP y ya va en camino.`,
          channelId: 'domy_alerts',
          ttl: 600,
          data: { type: 'ORDER_ASSIGNED', orderId: input.orderId, groupKey: `assigned_${input.orderId}` },
        })
        .catch(() => {});

      return {
        orderId: input.orderId,
        courierId,
        agreedPrice: Number(bid.bidAmount),
        status: 'ACCEPTED',
      };
    });
  },

  async acceptBid(clientId: string, input: AcceptBidInput) {
    return db.transaction(async (client) => {
      // 1. Bloquear orden
      const orderRes = await client.query(
        `SELECT id, client_id as "clientId", status FROM service_orders WHERE id = $1 FOR UPDATE`,
        [input.orderId]
      );

      if (orderRes.rows.length === 0) {
        throw new Error('Orden no encontrada');
      }

      const order = orderRes.rows[0];
      if (order.clientId !== clientId) {
        throw new Error('Solo el cliente que solicitó la orden puede aceptar una oferta');
      }

      if (order.status !== 'SEARCHING') {
        throw new Error('La orden ya ha sido asignada o cancelada');
      }

      // 2. Obtener y validar la oferta
      const bidRes = await client.query(
        `SELECT id, courier_id as "courierId", bid_amount as "bidAmount",
                status, COALESCE(last_offered_by, 'COURIER') as "lastOfferedBy"
         FROM order_bids
         WHERE id = $1 AND order_id = $2 FOR UPDATE`,
        [input.bidId, input.orderId]
      );

      if (bidRes.rows.length === 0) {
        throw new Error('Oferta no encontrada');
      }

      const bid = bidRes.rows[0];
      if (bid.status !== 'PENDING') {
        throw new Error('Esta oferta ya no está disponible');
      }
      if (bid.lastOfferedBy === 'CLIENT') {
        throw new Error('Debes esperar a que el conductor acepte tu contraoferta o envíe una nueva propuesta.');
      }

      // 3. Marcar la oferta seleccionada como ACCEPTED y las demás como REJECTED
      await client.query(
        `UPDATE order_bids SET status = 'ACCEPTED' WHERE id = $1`,
        [bid.id]
      );

      await client.query(
        `UPDATE order_bids SET status = 'REJECTED' WHERE order_id = $1 AND id != $2`,
        [input.orderId, bid.id]
      );

      // 4. Asignar orden al conductor
      await client.query(
        `UPDATE service_orders
         SET courier_id = $1, agreed_price = $2, status = 'ACCEPTED'
         WHERE id = $3`,
        [bid.courierId, bid.bidAmount, input.orderId]
      );

      // 5. Incrementar pedidos activos del conductor
      await client.query(
        `UPDATE courier_profiles
         SET active_orders_count = active_orders_count + 1
         WHERE user_id = $1`,
        [bid.courierId]
      );

      // Obtener datos detallados para el evento de Sockets
      const detailsRes = await client.query(
        `SELECT u.full_name as "courierName", u.phone as "courierPhone", u.rating_avg as "ratingAvg",
                u.avatar_url as "courierAvatarUrl", cp.vehicle_type as "vehicleType", cp.vehicle_plate as "vehiclePlate",
                cp.vehicle_model as "vehicleModel", cp.vehicle_color as "vehicleColor",
                uc.full_name as "clientName", uc.phone as "clientPhone"
         FROM users u
         JOIN courier_profiles cp ON u.id = cp.user_id
         CROSS JOIN users uc
         WHERE u.id = $1 AND uc.id = $2`,
        [bid.courierId, clientId]
      );

      const details = detailsRes.rows[0] || {};

      const assignedPayload = {
        orderId: input.orderId,
        status: 'ACCEPTED' as const,
        courier: {
          id: bid.courierId,
          fullName: details.courierName || 'Conductor',
          phone: details.courierPhone || '',
          avatarUrl: details.courierAvatarUrl || null,
          vehicleType: details.vehicleType || 'MOTO',
          vehiclePlate: details.vehiclePlate || '',
          vehicleModel: details.vehicleModel || null,
          vehicleColor: details.vehicleColor || null,
          ratingAvg: Number(details.ratingAvg || 5.0),
        },
        client: {
          id: clientId,
          fullName: details.clientName || 'Cliente',
          phone: details.clientPhone || '',
        },
        agreedPrice: Number(bid.bidAmount),
      };


      socketEvents.emitOrderAssigned(input.orderId, assignedPayload);
      socketEvents.emitOrderStatusChange(input.orderId, {
        orderId: input.orderId,
        newStatus: 'ACCEPTED',
        updatedAt: new Date().toISOString(),
      });

      pushNotificationService
        .sendToUser(bid.courierId, {
          title: '🎉 ¡Pedido adjudicado!',
          body: `El cliente aceptó tu tarifa ($${Number(bid.bidAmount || 0).toLocaleString('es-CO')} COP). Dirígete al punto de recogida.`,
          channelId: 'domy_alerts',
          ttl: 600,
          data: { type: 'ORDER_ASSIGNED', orderId: input.orderId, groupKey: `assigned_${input.orderId}` },
        })
        .catch(() => {});

      return {
        orderId: input.orderId,
        courierId: bid.courierId,
        agreedPrice: Number(bid.bidAmount),
        status: 'ACCEPTED',
      };
    });
  },

  async claimErrandAtomic(courierId: string, orderId: string) {
    return db.transaction(async (client) => {
      // 1. Validar conductor
      const courierRes = await client.query(
        `SELECT u.status, u.wallet_balance as "walletBalance", cp.active_orders_count as "activeOrdersCount",
                u.full_name as "fullName", u.phone, u.rating_avg as "ratingAvg",
                cp.vehicle_type as "vehicleType", cp.vehicle_plate as "vehiclePlate"
         FROM users u
         JOIN courier_profiles cp ON u.id = cp.user_id
         WHERE u.id = $1`,
        [courierId]
      );

      if (courierRes.rows.length === 0) {
        throw new Error('Conductor no encontrado');
      }

      const courier = courierRes.rows[0];
      if (courier.status === 'BLOCKED' || courier.status === 'SUSPENDED') {
        throw new Error('Conductor no autorizado');
      }

      if (Number(courier.activeOrdersCount) >= 3) {
        throw new Error('Límite de pedidos activos alcanzado');
      }

      // 2. Bloqueo atómico exclusivo de la fila de la orden
      const orderRes = await client.query(
        `SELECT id, client_id as "clientId", service_type as "serviceType", status, offered_price as "offeredPrice"
         FROM service_orders
         WHERE id = $1 FOR UPDATE`,
        [orderId]
      );

      if (orderRes.rows.length === 0) {
        throw new Error('Mandado no encontrado');
      }

      const order = orderRes.rows[0];
      if (order.serviceType !== 'ERRAND') {
        throw new Error('Esta orden no es un mandado directo');
      }

      if (order.status !== 'SEARCHING') {
        throw new Error('¡Lo sentimos! Otro conductor acaba de tomar este mandado.');
      }

      // Validar saldo mínimo del conductor (permite hasta -$4.000 COP incluyendo comisión)
      validateCourierWalletBalance(Number(courier.walletBalance || 0), Number(order.offeredPrice || 0));

      // 3. Adjudicar de inmediato al primer aceptante
      await client.query(
        `UPDATE service_orders
         SET courier_id = $1, agreed_price = offered_price, status = 'ACCEPTED'
         WHERE id = $2`,
        [courierId, orderId]
      );

      await client.query(
        `UPDATE courier_profiles
         SET active_orders_count = active_orders_count + 1
         WHERE user_id = $1`,
        [courierId]
      );

      // Obtener datos del cliente para notificar
      const clientRes = await client.query(
        `SELECT full_name as "clientName", phone as "clientPhone" FROM users WHERE id = $1`,
        [order.clientId]
      );
      const clientRow = clientRes.rows[0] || {};

      socketEvents.emitOrderAssigned(orderId, {
        orderId,
        status: 'ACCEPTED' as const,
        courier: {
          id: courierId,
          fullName: courier.fullName,
          phone: courier.phone,
          vehicleType: courier.vehicleType,
          vehiclePlate: courier.vehiclePlate,
          ratingAvg: Number(courier.ratingAvg || 5.0),
        },
        client: {
          id: order.clientId,
          fullName: clientRow.clientName || 'Cliente',
          phone: clientRow.clientPhone || '',
        },
        agreedPrice: Number(order.offeredPrice),
      });


      socketEvents.emitOrderStatusChange(orderId, {
        orderId,
        newStatus: 'ACCEPTED',
        updatedAt: new Date().toISOString(),
      });

      pushNotificationService
        .sendToUser(order.clientId, {
          title: '🛵 ¡Conductor asignado a tu mandado!',
          body: `${courier.fullName} aceptó tu mandado y ya se dirige al punto.`,
          channelId: 'domy_alerts',
          ttl: 600,
          data: { type: 'ORDER_ASSIGNED', orderId, groupKey: `assigned_${orderId}` },
        })
        .catch(() => {});

      return {
        orderId,
        courierId,
        agreedPrice: Number(order.offeredPrice),
        status: 'ACCEPTED',
        message: '¡Mandado adjudicado exitosamente!',
      };
    });
  },


  async getOrderBids(orderId: string): Promise<OrderBid[]> {
    const res = await db.query(
      `SELECT ob.id, ob.order_id as "orderId", ob.courier_id as "courierId",
              ob.bid_amount as "bidAmount", ob.eta_minutes as "etaMinutes",
              ob.status, ob.created_at as "createdAt",
              u.full_name as "courierName", u.rating_avg as "ratingAvg", u.rating_count as "ratingCount",
              cp.vehicle_type as "vehicleType", cp.vehicle_plate as "vehiclePlate"
       FROM order_bids ob
       JOIN users u ON ob.courier_id = u.id
       JOIN courier_profiles cp ON u.id = cp.user_id
       WHERE ob.order_id = $1
       ORDER BY ob.bid_amount ASC, ob.created_at ASC`,
      [orderId]
    );

    return res.rows.map((r) => ({
      id: r.id,
      orderId: r.orderId,
      courierId: r.courierId,
      bidAmount: Number(r.bidAmount),
      etaMinutes: r.etaMinutes,
      status: r.status,
      createdAt: r.createdAt,
      courier: {
        fullName: r.courierName,
        ratingAvg: Number(r.ratingAvg),
        ratingCount: r.ratingCount,
        vehicleType: r.vehicleType,
        vehiclePlate: r.vehiclePlate,
      },
    }));
  },
};
