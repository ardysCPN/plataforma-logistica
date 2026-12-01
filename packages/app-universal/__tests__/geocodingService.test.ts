import {
  geocodingService,
  normalizeColombianAddress,
  haversineKm,
  DEFAULT_CITY_CENTER,
} from '../services/geocodingService';

// Simular entorno offline/sin red para probar el catálogo local instantáneo y la normalización
const originalFetch = global.fetch;

describe('Geocoding Service - Precisión Local Colombia & Quibdó', () => {
  beforeEach(() => {
    (global as any).fetch = jest.fn().mockRejectedValue(new Error('offline test'));
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('debe normalizar abreviaturas de direcciones colombianas correctamente', () => {
    expect(normalizeColombianAddress('cra 1 # 24-15')).toBe('Carrera 1 # 24-15');
    expect(normalizeColombianAddress('cll 25 no. 8-12')).toBe('Calle 25 # 8-12');
    expect(normalizeColombianAddress('b/ cristo rey, diag 4 # 2-10')).toBe(
      'Barrio cristo rey, Diagonal 4 # 2-10'
    );
  });

  it('debe priorizar iglesias de Quibdó (y NO Quindío) cuando el usuario busca "iglesia" cerca de Quibdó', async () => {
    const results = await geocodingService.searchAddress('iglesia', DEFAULT_CITY_CENTER);
    expect(results.length).toBeGreaterThanOrEqual(3);
    expect(results.every((r) => r.city === 'Quibdó')).toBe(true);
    expect(results.every((r) => (r.distanceKm ?? 99) < 10)).toBe(true);
  });

  it('debe encontrar "Cristo Rey" en Quibdó instantáneamente', async () => {
    const results = await geocodingService.searchAddress('Cristo Rey', DEFAULT_CITY_CENTER);
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].shortName.toLowerCase()).toContain('cristo rey');
    expect(results[0].city).toBe('Quibdó');
  });

  it('debe calcular distancia Haversine aproximada correctamente', () => {
    const dist = haversineKm(DEFAULT_CITY_CENTER, { latitude: 5.6894, longitude: -76.6548 });
    expect(dist).toBeGreaterThan(0.5);
    expect(dist).toBeLessThan(2.0);
  });
});
