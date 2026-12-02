import { Request, Response } from 'express';
import { orderService } from './order.service';

export const orderController = {
  async createOrder(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user || req.user.role !== 'CLIENT') {
        res.status(403).json({ error: 'Solo los clientes pueden crear órdenes' });
        return;
      }
      const order = await orderService.createOrder(req.user.id, req.body);
      res.status(201).json(order);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error creando la orden';
      res.status(400).json({ error: message });
    }
  },

  async updateStatus(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user || req.user.role !== 'COURIER') {
        res.status(403).json({ error: 'Solo el conductor asignado puede actualizar el estado' });
        return;
      }
      const { orderId } = req.params;
      const { status } = req.body;
      const result = await orderService.updateStatus(orderId, req.user.id, status);
      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error actualizando estado';
      res.status(400).json({ error: message });
    }
  },

  async verifyPin(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user || req.user.role !== 'COURIER') {
        res.status(403).json({ error: 'Solo el conductor asignado puede finalizar la entrega con PIN' });
        return;
      }
      const { orderId, pin } = req.body;
      const result = await orderService.completeOrderWithPin(orderId, req.user.id, pin);
      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error validando código PIN';
      res.status(400).json({ error: message });
    }
  },

  async getOrder(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }
      const { id } = req.params;
      const order = await orderService.getOrderById(id, req.user.id);
      res.json(order);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error obteniendo la orden';
      res.status(404).json({ error: message });
    }
  },

  async cancelOrder(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }
      const { orderId } = req.params;
      const result = await orderService.cancelOrder(orderId, req.user.id);
      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error cancelando la orden';
      res.status(400).json({ error: message });
    }
  },

  async getNearbyCouriers(req: Request, res: Response): Promise<void> {
    try {
      const lat = Number(req.query.lat) || 6.2442;
      const lng = Number(req.query.lng) || -75.5812;
      const radius = Number(req.query.radius) || 15000;
      const couriers = await orderService.getNearbyCouriers(lat, lng, radius);
      res.json(couriers);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error obteniendo conductores';
      res.status(500).json({ error: message });
    }
  },

  async getAvailable(req: Request, res: Response): Promise<void> {
    try {
      const courierId = req.user?.role === 'COURIER' ? req.user.id : undefined;
      const orders = await orderService.getAvailableOrders(courierId);
      res.json(orders);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error obteniendo órdenes disponibles';
      res.status(500).json({ error: message });
    }
  },

  async getHistory(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }
      const history = await orderService.getMyOrderHistory(req.user.id, req.user.role);
      res.json(history);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al obtener historial';
      res.status(500).json({ error: message });
    }
  },

  async getMyActive(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }
      const activeData = await orderService.getActiveOrderForUser(req.user.id, req.user.role);
      res.json(activeData);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error obteniendo orden activa';
      res.status(500).json({ error: message });
    }
  },

  async rateOrder(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }
      const { orderId } = req.params;
      const { score, comment, feedbackTags } = req.body;
      const result = await orderService.rateOrder(req.user.id, orderId, Number(score), comment, feedbackTags);
      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al calificar el servicio';
      res.status(400).json({ error: message });
    }
  },

  async createPqr(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }
      const { orderId } = req.params;
      const { category, description } = req.body;
      const result = await orderService.createPqrTicket(req.user.id, orderId, category, description);
      res.status(201).json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error creando ticket PQR';
      res.status(400).json({ error: message });
    }
  },

  async getPublicTrack(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      const tracking = await orderService.getPublicTrackingInfo(id);
      res.json(tracking);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al consultar rastreo';
      res.status(404).json({ error: message });
    }
  },

  async updateCourierLocation(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user || req.user.role !== 'COURIER') {
        res.status(403).json({ error: 'Solo conductores pueden emitir telemetría de ubicación' });
        return;
      }
      const { latitude, longitude, bearing, speed, activeOrderIds } = req.body;
      if (typeof latitude !== 'number' || typeof longitude !== 'number') {
        res.status(400).json({ error: 'Coordenadas de latitud y longitud requeridas' });
        return;
      }
      const result = await orderService.updateCourierLocation(req.user.id, {
        latitude,
        longitude,
        bearing,
        speed,
        activeOrderIds,
      });
      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al actualizar ubicación';
      res.status(500).json({ error: message });
    }
  },

  async getCourierAvailability(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user || req.user.role !== 'COURIER') {
        res.status(403).json({ error: 'Solo conductores pueden consultar disponibilidad' });
        return;
      }
      const data = await orderService.getCourierAvailability(req.user.id);
      res.json(data);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error consultando disponibilidad';
      res.status(500).json({ error: message });
    }
  },

  async setCourierAvailability(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user || req.user.role !== 'COURIER') {
        res.status(403).json({ error: 'Solo conductores pueden cambiar su disponibilidad' });
        return;
      }
      const { isOnline } = req.body as { isOnline: boolean };
      const data = await orderService.setCourierAvailability(req.user.id, Boolean(isOnline));
      res.json(data);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error actualizando disponibilidad';
      res.status(500).json({ error: message });
    }
  },

  async getCourierRatings(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }
      const ratingsData = await orderService.getCourierRatings(req.user.id);
      res.json(ratingsData);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al consultar calificaciones';
      res.status(500).json({ error: message });
    }
  },
};


