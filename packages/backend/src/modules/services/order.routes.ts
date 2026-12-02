import { Router } from 'express';
import { orderController } from './order.controller';
import { authenticateJWT, requireRole } from '../../middlewares/auth';
import { validate } from '../../middlewares/validate';
import { createOrderSchema, verifyOtpSchema, courierAvailabilitySchema } from '@plataforma/shared';

export const orderRouter = Router();

orderRouter.post(
  '/',
  authenticateJWT,
  requireRole(['CLIENT']),
  validate(createOrderSchema),
  orderController.createOrder
);

orderRouter.get('/nearby-couriers', authenticateJWT, orderController.getNearbyCouriers);
orderRouter.get('/available', authenticateJWT, orderController.getAvailable);
orderRouter.get('/history', authenticateJWT, orderController.getHistory);
orderRouter.get('/my-active', authenticateJWT, orderController.getMyActive);
orderRouter.post('/courier/location', authenticateJWT, requireRole(['COURIER']), orderController.updateCourierLocation);
orderRouter.get('/courier/availability', authenticateJWT, requireRole(['COURIER']), orderController.getCourierAvailability);
orderRouter.patch(
  '/courier/availability',
  authenticateJWT,
  requireRole(['COURIER']),
  validate(courierAvailabilitySchema),
  orderController.setCourierAvailability
);
orderRouter.get('/courier/ratings', authenticateJWT, requireRole(['COURIER']), orderController.getCourierRatings);
orderRouter.get('/public-track/:id', orderController.getPublicTrack);

orderRouter.get('/:id', authenticateJWT, orderController.getOrder);

orderRouter.post('/:orderId/rate', authenticateJWT, orderController.rateOrder);
orderRouter.post('/:orderId/pqr', authenticateJWT, orderController.createPqr);



orderRouter.post(
  '/:orderId/cancel',
  authenticateJWT,
  requireRole(['CLIENT']),
  orderController.cancelOrder
);

orderRouter.patch(
  '/:orderId/status',
  authenticateJWT,
  requireRole(['COURIER']),
  orderController.updateStatus
);

orderRouter.post(
  '/complete-pin',
  authenticateJWT,
  requireRole(['COURIER']),
  validate(verifyOtpSchema),
  orderController.verifyPin
);
