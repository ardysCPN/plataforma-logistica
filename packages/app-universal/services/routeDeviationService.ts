import { GeoPoint, ServiceType } from '@plataforma/shared';

/**
 * Calcula la distancia mínima en metros entre la posición actual del conductor
 * y la línea de ruta planificada (coordenadas OSRM [longitud, latitud]),
 * además de utilidades de rumbo geográfico (bearing) para rotación fluida en mapa.
 */

const EARTH_RADIUS_METERS = 6371000;

export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

/**
 * Calcula el ángulo de rumbo (0° = Norte, 90° = Este, 180° = Sur, 270° = Oeste)
 * entre dos coordenadas GPS sucesivas. Fundamental cuando el sensor GPS reporta heading = 0.
 */
export function computeBearingDegrees(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number
): number {
  const toRad = Math.PI / 180;
  const toDeg = 180 / Math.PI;
  const lat1 = fromLat * toRad;
  const lat2 = toLat * toRad;
  const dLon = (toLon - fromLon) * toRad;

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const brng = Math.atan2(y, x) * toDeg;
  return (brng + 360) % 360;
}

/**
 * Distancia perpendicular en metros desde un punto a un segmento de recta A-B
 */
function pointToSegmentDistanceMeters(
  pLat: number,
  pLng: number,
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number
): number {
  const toRad = Math.PI / 180;
  const meanLat = ((aLat + bLat) / 2) * toRad;
  const cosLat = Math.cos(meanLat);

  const ax = aLng * toRad * EARTH_RADIUS_METERS * cosLat;
  const ay = aLat * toRad * EARTH_RADIUS_METERS;
  const bx = bLng * toRad * EARTH_RADIUS_METERS * cosLat;
  const by = bLat * toRad * EARTH_RADIUS_METERS;
  const px = pLng * toRad * EARTH_RADIUS_METERS * cosLat;
  const py = pLat * toRad * EARTH_RADIUS_METERS;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;

  if (lenSq === 0) {
    return Math.hypot(px - ax, py - ay);
  }

  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));

  const projX = ax + t * dx;
  const projY = ay + t * dy;

  return Math.hypot(px - projX, py - projY);
}

export interface DeviationPolicy {
  thresholdMeters: number;
  requiredConsecutivePings: number;
  destinationBufferMeters: number;
}

/**
 * Política inteligente de desvíos según el tipo de servicio:
 * - TRANSPORT (Transporte de personas): más estricto (220m, 2 pings) por seguridad del pasajero.
 * - DELIVERY / ERRAND (Domicilio / Mandado): margen más flexible (350m, 3 pings) para permitir atajos urbanos.
 */
export function getDeviationPolicy(serviceType?: ServiceType | string): DeviationPolicy {
  if (serviceType === 'TRANSPORT') {
    return {
      thresholdMeters: 220,
      requiredConsecutivePings: 2,
      destinationBufferMeters: 120,
    };
  }
  return {
    thresholdMeters: 350,
    requiredConsecutivePings: 3,
    destinationBufferMeters: 150,
  };
}

export interface DeviationCheckResult {
  isDeviated: boolean;
  distanceMeters: number;
  thresholdMeters: number;
}

export const routeDeviationService = {
  getDeviationPolicy,

  /**
   * Calcula la distancia más corta del conductor a la ruta en metros.
   * routeCoords viene en formato GeoJSON [longitude, latitude].
   */
  getDistanceToRoute(
    courierLocation: { latitude: number; longitude: number },
    routeCoords: [number, number][]
  ): number {
    if (!courierLocation || !routeCoords || routeCoords.length === 0) {
      return 0;
    }

    if (routeCoords.length === 1) {
      const [lng, lat] = routeCoords[0];
      return haversineDistanceMeters(
        courierLocation.latitude,
        courierLocation.longitude,
        lat,
        lng
      );
    }

    let minDistance = Infinity;
    for (let i = 0; i < routeCoords.length - 1; i++) {
      const [aLng, aLat] = routeCoords[i];
      const [bLng, bLat] = routeCoords[i + 1];
      const dist = pointToSegmentDistanceMeters(
        courierLocation.latitude,
        courierLocation.longitude,
        aLat,
        aLng,
        bLat,
        bLng
      );
      if (dist < minDistance) {
        minDistance = dist;
      }
    }

    return minDistance;
  },

  /**
   * Determina si el conductor se ha desviado significativamente de la ruta planificada.
   */
  checkDeviation(
    courierLocation: { latitude: number; longitude: number } | null | undefined,
    routeCoords: [number, number][],
    destinationPoint?: GeoPoint | null,
    thresholdMeters?: number,
    serviceType?: ServiceType | string
  ): DeviationCheckResult {
    const policy = getDeviationPolicy(serviceType);
    const effectiveThreshold = thresholdMeters ?? policy.thresholdMeters;

    if (!courierLocation || !routeCoords || routeCoords.length < 2) {
      return { isDeviated: false, distanceMeters: 0, thresholdMeters: effectiveThreshold };
    }

    // Si ya está muy cerca del destino objetivo, no generar falsas alertas por maniobras de llegada
    if (destinationPoint) {
      const distToDest = haversineDistanceMeters(
        courierLocation.latitude,
        courierLocation.longitude,
        destinationPoint.latitude,
        destinationPoint.longitude
      );
      if (distToDest < policy.destinationBufferMeters) {
        return { isDeviated: false, distanceMeters: distToDest, thresholdMeters: effectiveThreshold };
      }
    }

    const distanceMeters = this.getDistanceToRoute(courierLocation, routeCoords);
    const isDeviated = distanceMeters > effectiveThreshold;

    return {
      isDeviated,
      distanceMeters,
      thresholdMeters: effectiveThreshold,
    };
  },
};
