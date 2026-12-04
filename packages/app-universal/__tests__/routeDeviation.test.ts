import {
  computeBearingDegrees,
  getDeviationPolicy,
  haversineDistanceMeters,
  routeDeviationService,
} from '../services/routeDeviationService';

describe('routeDeviationService & rumbo GPS (Quibdó)', () => {
  // Ruta recta Norte-Sur ~1.1 km en Quibdó (lat 5.6900 -> 5.7000 en lng -76.6580)
  const routeCoords: [number, number][] = [
    [-76.658, 5.69],
    [-76.658, 5.695],
    [-76.658, 5.7],
  ];
  const destination = { latitude: 5.7, longitude: -76.658 };

  it('calcula correctamente el rumbo geográfico en los 4 puntos cardinales', () => {
    const north = computeBearingDegrees(5.69, -76.658, 5.695, -76.658);
    const east = computeBearingDegrees(5.69, -76.658, 5.69, -76.653);
    const south = computeBearingDegrees(5.695, -76.658, 5.69, -76.658);
    const west = computeBearingDegrees(5.69, -76.653, 5.69, -76.658);

    expect(north).toBeLessThan(2);
    expect(east).toBeGreaterThan(88);
    expect(east).toBeLessThan(92);
    expect(south).toBeGreaterThan(178);
    expect(south).toBeLessThan(182);
    expect(west).toBeGreaterThan(268);
    expect(west).toBeLessThan(272);
  });

  it('aplica políticas diferenciadas entre TRANSPORT (estricto) y DELIVERY/ERRAND (atajos)', () => {
    const transportPolicy = getDeviationPolicy('TRANSPORT');
    const deliveryPolicy = getDeviationPolicy('DELIVERY');
    const errandPolicy = getDeviationPolicy('ERRAND');

    expect(transportPolicy.thresholdMeters).toBe(220);
    expect(transportPolicy.requiredConsecutivePings).toBe(2);
    expect(deliveryPolicy.thresholdMeters).toBe(350);
    expect(deliveryPolicy.requiredConsecutivePings).toBe(3);
    expect(errandPolicy.thresholdMeters).toBe(350);
  });

  it('en TRANSPORT no alerta a ~150m pero sí alerta a ~260m de desvío', () => {
    // 0.00135° de longitud en lat 5.695 ≈ 149m; 0.00235° ≈ 260m
    const nearPoint = { latitude: 5.695, longitude: -76.658 + 0.00135 };
    const farPoint = { latitude: 5.695, longitude: -76.658 + 0.00235 };

    const nearRes = routeDeviationService.checkDeviation(nearPoint, routeCoords, destination, undefined, 'TRANSPORT');
    const farRes = routeDeviationService.checkDeviation(farPoint, routeCoords, destination, undefined, 'TRANSPORT');

    expect(nearRes.distanceMeters).toBeGreaterThan(130);
    expect(nearRes.distanceMeters).toBeLessThan(175);
    expect(nearRes.isDeviated).toBe(false);

    expect(farRes.distanceMeters).toBeGreaterThan(240);
    expect(farRes.isDeviated).toBe(true);
    expect(farRes.thresholdMeters).toBe(220);
  });

  it('en DELIVERY permite atajos de ~260m pero alerta si supera los 350m (~400m)', () => {
    const shortcutPoint = { latitude: 5.695, longitude: -76.658 + 0.00235 }; // ~260m
    const bigDeviationPoint = { latitude: 5.695, longitude: -76.658 + 0.00365 }; // ~404m

    const shortcutRes = routeDeviationService.checkDeviation(
      shortcutPoint,
      routeCoords,
      destination,
      undefined,
      'DELIVERY'
    );
    const bigDevRes = routeDeviationService.checkDeviation(
      bigDeviationPoint,
      routeCoords,
      destination,
      undefined,
      'DELIVERY'
    );

    expect(shortcutRes.isDeviated).toBe(false);
    expect(bigDevRes.isDeviated).toBe(true);
    expect(bigDevRes.thresholdMeters).toBe(350);
  });

  it('no dispara falsas alertas cuando el conductor ya está en zona de llegada (<120m del destino)', () => {
    const arrivalPoint = { latitude: 5.7, longitude: -76.658 + 0.0008 }; // ~88m del destino
    const dist = haversineDistanceMeters(
      arrivalPoint.latitude,
      arrivalPoint.longitude,
      destination.latitude,
      destination.longitude
    );
    expect(dist).toBeLessThan(120);

    const check = routeDeviationService.checkDeviation(
      arrivalPoint,
      routeCoords,
      destination,
      50, // incluso con umbral manual estricto, el buffer de destino evita falsa alerta
      'TRANSPORT'
    );
    expect(check.isDeviated).toBe(false);
  });
});
