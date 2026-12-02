import { biddingService } from '../src/modules/bidding/bidding.service';
import { orderService } from '../src/modules/services/order.service';
import { db } from '../src/config/database';
import { socketEvents } from '../src/sockets/socket.manager';
import { pushNotificationService } from '../src/services/pushNotification.service';

jest.mock('../src/config/database', () => ({
  db: {
    query: jest.fn(),
    transaction: jest.fn(),
  },
}));

jest.mock('../src/sockets/socket.manager', () => ({
  socketEvents: {
    emitBidReceived: jest.fn(),
    emitBidCounterClient: jest.fn(),
    emitOrderAssigned: jest.fn(),
    emitOrderStatusChange: jest.fn(),
    syncCourierAvailability: jest.fn().mockResolvedValue(undefined),
  },
}));

jest.mock('../src/services/pushNotification.service', () => ({
  pushNotificationService: {
    sendToUser: jest.fn().mockResolvedValue(undefined),
    sendNewOrderToNearbyCouriers: jest.fn().mockResolvedValue(undefined),
  },
}));

describe('Negociación Bidireccional y Disponibilidad en Tiempo Real', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('debe permitir al conductor MODIFICAR una oferta existente sin crear duplicados y notificar al cliente', async () => {
    const queryMock = db.query as jest.Mock;
    queryMock
      // 1. Perfil del conductor
      .mockResolvedValueOnce({
        rows: [
          {
            fullName: 'Carlos Moto',
            status: 'ACTIVE',
            walletBalance: 20000,
            ratingAvg: 4.9,
            avatarUrl: null,
            vehicleType: 'MOTO',
            vehiclePlate: 'ABC-123',
            vehicleModel: 'FZ',
            vehicleColor: 'Negro',
            activeOrdersCount: 0,
          },
        ],
      })
      // 2. Orden en SEARCHING
      .mockResolvedValueOnce({
        rows: [{ id: 'order-1', clientId: 'client-1', status: 'SEARCHING', serviceType: 'DELIVERY' }],
      })
      // 3. Oferta PENDING ya existente
      .mockResolvedValueOnce({ rows: [{ id: 'bid-1' }] })
      // 4. UPDATE de la oferta existente
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'bid-1',
            orderId: 'order-1',
            courierId: 'courier-1',
            bidAmount: 9500,
            etaMinutes: 8,
            status: 'PENDING',
            lastOfferedBy: 'COURIER',
            createdAt: '2026-12-01T10:00:00Z',
            updatedAt: '2026-12-01T10:02:00Z',
          },
        ],
      });

    const result = await biddingService.submitBid('courier-1', {
      orderId: 'order-1',
      bidAmount: 9500,
      etaMinutes: 8,
    });

    expect(result.isUpdate).toBe(true);
    expect(result.bidAmount).toBe(9500);
    expect(socketEvents.emitBidReceived).toHaveBeenCalledWith(
      'client-1',
      expect.objectContaining({
        bidId: 'bid-1',
        bidAmount: 9500,
        lastOfferedBy: 'COURIER',
        isUpdate: true,
      })
    );
    expect(pushNotificationService.sendToUser).toHaveBeenCalledWith(
      'client-1',
      expect.objectContaining({ title: expect.stringContaining('actualizó su oferta') })
    );
  });

  it('debe permitir al cliente CONTRAOFERTAR la propuesta de un conductor y notificarle en vivo', async () => {
    const queryMock = db.query as jest.Mock;
    queryMock
      // 1. Orden pertenece al cliente y está en SEARCHING
      .mockResolvedValueOnce({
        rows: [{ id: 'order-1', clientId: 'client-1', status: 'SEARCHING', clientName: 'Ana Cliente' }],
      })
      // 2. Bid pendiente del conductor
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'bid-1',
            courierId: 'courier-1',
            bidAmount: 10000,
            etaMinutes: 10,
            status: 'PENDING',
            createdAt: '2026-12-01T10:00:00Z',
            courierName: 'Carlos Moto',
            courierRating: 4.9,
            courierAvatarUrl: null,
            vehicleType: 'MOTO',
            vehiclePlate: 'ABC-123',
            vehicleModel: null,
            vehicleColor: null,
          },
        ],
      })
      // 3. UPDATE order_bids
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'bid-1',
            orderId: 'order-1',
            courierId: 'courier-1',
            bidAmount: 8500,
            lastOfferedBy: 'CLIENT',
            updatedAt: '2026-12-01T10:03:00Z',
          },
        ],
      });

    const res = await biddingService.counterOfferBidByClient('client-1', {
      orderId: 'order-1',
      bidId: 'bid-1',
      counterAmount: 8500,
    });

    expect(res.bidAmount).toBe(8500);
    expect(res.lastOfferedBy).toBe('CLIENT');
    expect(socketEvents.emitBidCounterClient).toHaveBeenCalledWith(
      'courier-1',
      'order-1',
      expect.objectContaining({
        bidId: 'bid-1',
        counterAmount: 8500,
        previousAmount: 10000,
      })
    );
    expect(pushNotificationService.sendToUser).toHaveBeenCalledWith(
      'courier-1',
      expect.objectContaining({ title: expect.stringContaining('Contraoferta') })
    );
  });

  it('debe sincronizar disponibilidad del conductor en BD y sala Socket.IO couriers:available', async () => {
    (db.query as jest.Mock).mockResolvedValueOnce({ rows: [] });

    const res = await orderService.setCourierAvailability('courier-1', false);

    expect(res).toEqual({ isOnline: false });
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('SET is_online = $1'),
      [false, 'courier-1']
    );
    expect(socketEvents.syncCourierAvailability).toHaveBeenCalledWith('courier-1', false);
  });

  it('debe rechazar una oferta si la comisión proyectada deja al conductor por debajo de -$4.000 COP', async () => {
    const queryMock = db.query as jest.Mock;
    queryMock.mockResolvedValueOnce({
      rows: [
        {
          fullName: 'Carlos Moto',
          status: 'ACTIVE',
          walletBalance: -3500,
          ratingAvg: 4.9,
          avatarUrl: null,
          vehicleType: 'MOTO',
          vehiclePlate: 'ABC-123',
          vehicleModel: null,
          vehicleColor: null,
          activeOrdersCount: 0,
        },
      ],
    });

    await expect(
      biddingService.submitBid('courier-1', {
        orderId: 'order-1',
        bidAmount: 10000, // comisión 10% = 1.000 -> -3.500 - 1.000 = -4.500 < -4.000
        etaMinutes: 8,
      })
    ).rejects.toThrow(/Saldo insuficiente/i);
  });

  it('debe impedir que el cliente acepte su propia contraoferta antes de que el conductor responda', async () => {
    const mockClient = {
      query: jest
        .fn()
        // 1. Orden en SEARCHING del cliente
        .mockResolvedValueOnce({ rows: [{ id: 'order-1', clientId: 'client-1', status: 'SEARCHING' }] })
        // 2. Bid cuya última oferta fue hecha por el CLIENTE
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'bid-1',
              courierId: 'courier-1',
              bidAmount: 7000,
              status: 'PENDING',
              lastOfferedBy: 'CLIENT',
            },
          ],
        }),
    };

    (db.transaction as jest.Mock).mockImplementationOnce(async (cb: any) => cb(mockClient));

    await expect(
      biddingService.acceptBid('client-1', { orderId: 'order-1', bidId: 'bid-1' })
    ).rejects.toThrow(/esperar a que el conductor acepte/i);
  });
});
