import { GeoPoint } from '@plataforma/shared';
import { appStorage } from './storage';

export interface GeocodingSuggestion {
  displayName: string;
  shortName: string;
  latitude: number;
  longitude: number;
  city?: string;
  neighbourhood?: string;
  distanceKm?: number;
  source?: 'LOCAL' | 'PHOTON' | 'NOMINATIM';
}

export interface DetectedCityInfo {
  city: string;
  state?: string;
  latitude: number;
  longitude: number;
}

const geocodeCache = new Map<string, GeocodingSuggestion[]>();
let detectedCityCache: DetectedCityInfo | null = null;

const NOMINATIM_HEADERS = {
  'Accept-Language': 'es-CO,es;q=0.9',
  'User-Agent': 'DOMYLogisticaApp/1.0.10 (contacto@adhsolutions.tech)',
};
const NOMINATIM_EMAIL = 'contacto@adhsolutions.tech';

// Coordenadas de referencia de Quibdó, Chocó (ciudad principal de operación)
export const DEFAULT_CITY_CENTER: GeoPoint = { latitude: 5.6947, longitude: -76.6611 };

// Límites geográficos de Colombia para descartar resultados de otros países
const isInColombia = (lat: number, lon: number): boolean => {
  return lat >= -4.3 && lat <= 13.6 && lon >= -81.9 && lon <= -66.8;
};

// Distancia real en kilómetros (fórmula de Haversine)
export const haversineKm = (a: GeoPoint, b: GeoPoint): number => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

const stripAccents = (str: string): string =>
  str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

/**
 * Normaliza abreviaturas frecuentes de nomenclatura urbana colombiana
 * (Cra -> Carrera, Cl/Cll -> Calle, Diag -> Diagonal, Tv -> Transversal, Av -> Avenida, B/ -> Barrio)
 */
export const normalizeColombianAddress = (raw: string): string => {
  return raw
    .trim()
    .replace(/\b(cra|kr|krr|k)\.?\s*(?=\d)/gi, 'Carrera ')
    .replace(/\b(cll|cl)\.?\s*(?=\d)/gi, 'Calle ')
    .replace(/\b(diag|dg)\.?\s*(?=\d)/gi, 'Diagonal ')
    .replace(/\b(transv|trans|tv)\.?\s*(?=\d)/gi, 'Transversal ')
    .replace(/\b(avda|av)\.?\s+/gi, 'Avenida ')
    .replace(/\b(b\/|bo\.)\s*/gi, 'Barrio ')
    .replace(/\b(no\.|nro\.|n°)\s*/gi, '# ')
    .replace(/\s+/g, ' ')
    .trim();
};

interface LocalPoiEntry {
  shortName: string;
  displayName: string;
  keywords: string[];
  latitude: number;
  longitude: number;
  city: string;
  neighbourhood: string;
}

// Catálogo local de alta precisión para Quibdó, Chocó (respuesta < 5ms, $0 costo)
// Garantiza resultados exactos para iglesias, barrios y puntos de referencia locales
const QUIBDO_LOCAL_POIS: LocalPoiEntry[] = [
  {
    shortName: 'Catedral San Francisco de Asís',
    displayName: 'Catedral San Francisco de Asís (Iglesia Principal), Parque Centenario, Centro, Quibdó',
    keywords: ['iglesia', 'catedral', 'san francisco', 'parroquia', 'centro', 'templo'],
    latitude: 5.6919,
    longitude: -76.6612,
    city: 'Quibdó',
    neighbourhood: 'Centro',
  },
  {
    shortName: 'Barrio Cristo Rey',
    displayName: 'Barrio Cristo Rey, Quibdó, Chocó',
    keywords: ['cristo rey', 'barrio cristo rey', 'iglesia cristo rey', 'parroquia cristo rey'],
    latitude: 5.6894,
    longitude: -76.6548,
    city: 'Quibdó',
    neighbourhood: 'Cristo Rey',
  },
  {
    shortName: 'Iglesia Parroquia Cristo Rey',
    displayName: 'Iglesia Parroquia Cristo Rey, Barrio Cristo Rey, Quibdó, Chocó',
    keywords: ['iglesia', 'cristo rey', 'parroquia', 'templo'],
    latitude: 5.6898,
    longitude: -76.6552,
    city: 'Quibdó',
    neighbourhood: 'Cristo Rey',
  },
  {
    shortName: 'Iglesia San Vicente de Paúl',
    displayName: 'Iglesia San Vicente de Paúl, Barrio San Vicente, Quibdó, Chocó',
    keywords: ['iglesia', 'san vicente', 'parroquia', 'templo'],
    latitude: 5.6936,
    longitude: -76.6561,
    city: 'Quibdó',
    neighbourhood: 'San Vicente',
  },
  {
    shortName: 'Iglesia Niño Jesús',
    displayName: 'Iglesia del Niño Jesús, Barrio Niño Jesús, Quibdó, Chocó',
    keywords: ['iglesia', 'nino jesus', 'parroquia', 'templo'],
    latitude: 5.6867,
    longitude: -76.6512,
    city: 'Quibdó',
    neighbourhood: 'Niño Jesús',
  },
  {
    shortName: 'Iglesia Nuestra Señora de Fátima (Medrano)',
    displayName: 'Iglesia Nuestra Señora de Fátima, Barrio Nicolás Medrano, Quibdó, Chocó',
    keywords: ['iglesia', 'fatima', 'medrano', 'nicolas medrano', 'parroquia'],
    latitude: 5.6838,
    longitude: -76.6476,
    city: 'Quibdó',
    neighbourhood: 'Nicolás Medrano',
  },
  {
    shortName: 'Iglesia La Sagrada Familia (Jardín)',
    displayName: 'Iglesia La Sagrada Familia, Barrio El Jardín, Quibdó, Chocó',
    keywords: ['iglesia', 'sagrada familia', 'jardin', 'parroquia'],
    latitude: 5.6968,
    longitude: -76.6494,
    city: 'Quibdó',
    neighbourhood: 'El Jardín',
  },
  {
    shortName: 'Parque Centenario',
    displayName: 'Parque Centenario, Malecón / Centro, Quibdó, Chocó',
    keywords: ['parque', 'centenario', 'centro', 'malecon'],
    latitude: 5.6921,
    longitude: -76.6615,
    city: 'Quibdó',
    neighbourhood: 'Centro',
  },
  {
    shortName: 'Malecón de Quibdó',
    displayName: 'Malecón de Quibdó, Carrera 1, Centro, Quibdó, Chocó',
    keywords: ['malecon', 'carrera 1', 'rio atrato', 'centro'],
    latitude: 5.6926,
    longitude: -76.6621,
    city: 'Quibdó',
    neighbourhood: 'Centro',
  },
  {
    shortName: 'Hospital Departamental San Francisco de Asís',
    displayName: 'Hospital San Francisco de Asís, Carrera 1 # 31-25, Quibdó, Chocó',
    keywords: ['hospital', 'san francisco', 'urgencias', 'clinica', 'salud'],
    latitude: 5.6989,
    longitude: -76.6615,
    city: 'Quibdó',
    neighbourhood: 'Yesquita',
  },
  {
    shortName: 'Universidad Tecnológica del Chocó (UTCH)',
    displayName: 'UTCH - Universidad Tecnológica del Chocó, Ciudadela Universitaria, Nicolás Medrano, Quibdó',
    keywords: ['utch', 'universidad', 'tecnologica', 'choco', 'ciudadela', 'medrano'],
    latitude: 5.6815,
    longitude: -76.6461,
    city: 'Quibdó',
    neighbourhood: 'Nicolás Medrano',
  },
  {
    shortName: 'Aeropuerto El Caraño',
    displayName: 'Aeropuerto El Caraño, Quibdó, Chocó',
    keywords: ['aeropuerto', 'el carano', 'carano', 'vuelos'],
    latitude: 5.6908,
    longitude: -76.6412,
    city: 'Quibdó',
    neighbourhood: 'El Caraño',
  },
  {
    shortName: 'Terminal de Transportes de Quibdó',
    displayName: 'Terminal de Transportes, Quibdó, Chocó',
    keywords: ['terminal', 'transportes', 'buses'],
    latitude: 5.6869,
    longitude: -76.6468,
    city: 'Quibdó',
    neighbourhood: 'Nicolás Medrano',
  },
  {
    shortName: 'Barrio Yesquita',
    displayName: 'Barrio Yesquita, Quibdó, Chocó',
    keywords: ['yesquita', 'barrio yesquita'],
    latitude: 5.6974,
    longitude: -76.6596,
    city: 'Quibdó',
    neighbourhood: 'Yesquita',
  },
  {
    shortName: 'Barrio Yesca Grande',
    displayName: 'Barrio Yesca Grande, Quibdó, Chocó',
    keywords: ['yesca', 'yesca grande', 'barrio yesca'],
    latitude: 5.6952,
    longitude: -76.6584,
    city: 'Quibdó',
    neighbourhood: 'Yesca Grande',
  },
  {
    shortName: 'Barrio Alameda Reyes',
    displayName: 'Barrio Alameda Reyes, Quibdó, Chocó',
    keywords: ['alameda', 'alameda reyes', 'reyes'],
    latitude: 5.6939,
    longitude: -76.6589,
    city: 'Quibdó',
    neighbourhood: 'Alameda Reyes',
  },
  {
    shortName: 'Barrio Niño Jesús',
    displayName: 'Barrio Niño Jesús, Quibdó, Chocó',
    keywords: ['nino jesus', 'barrio nino jesus'],
    latitude: 5.6865,
    longitude: -76.6518,
    city: 'Quibdó',
    neighbourhood: 'Niño Jesús',
  },
  {
    shortName: 'Barrio San Vicente',
    displayName: 'Barrio San Vicente, Quibdó, Chocó',
    keywords: ['san vicente', 'barrio san vicente'],
    latitude: 5.6932,
    longitude: -76.6556,
    city: 'Quibdó',
    neighbourhood: 'San Vicente',
  },
  {
    shortName: 'Barrio El Jardín',
    displayName: 'Barrio El Jardín, Quibdó, Chocó',
    keywords: ['jardin', 'el jardin', 'barrio jardin'],
    latitude: 5.6971,
    longitude: -76.6488,
    city: 'Quibdó',
    neighbourhood: 'El Jardín',
  },
  {
    shortName: 'Barrio Kennedy',
    displayName: 'Barrio Kennedy, Quibdó, Chocó',
    keywords: ['kennedy', 'barrio kennedy'],
    latitude: 5.6996,
    longitude: -76.6542,
    city: 'Quibdó',
    neighbourhood: 'Kennedy',
  },
  {
    shortName: 'Barrio Nicolás Medrano',
    displayName: 'Barrio Nicolás Medrano, Quibdó, Chocó',
    keywords: ['medrano', 'nicolas medrano', 'barrio medrano'],
    latitude: 5.6844,
    longitude: -76.6485,
    city: 'Quibdó',
    neighbourhood: 'Nicolás Medrano',
  },
  {
    shortName: 'Barrio Huapango',
    displayName: 'Barrio Huapango, Quibdó, Chocó',
    keywords: ['huapango', 'barrio huapango'],
    latitude: 5.6879,
    longitude: -76.6578,
    city: 'Quibdó',
    neighbourhood: 'Huapango',
  },
  {
    shortName: 'Barrio La Esmeralda',
    displayName: 'Barrio La Esmeralda, Quibdó, Chocó',
    keywords: ['esmeralda', 'la esmeralda', 'barrio esmeralda'],
    latitude: 5.6904,
    longitude: -76.6511,
    city: 'Quibdó',
    neighbourhood: 'La Esmeralda',
  },
  {
    shortName: 'Barrio Las Margaritas',
    displayName: 'Barrio Las Margaritas, Quibdó, Chocó',
    keywords: ['margaritas', 'las margaritas'],
    latitude: 5.6941,
    longitude: -76.6524,
    city: 'Quibdó',
    neighbourhood: 'Las Margaritas',
  },
  {
    shortName: 'Barrio Buenos Aires',
    displayName: 'Barrio Buenos Aires, Quibdó, Chocó',
    keywords: ['buenos aires', 'barrio buenos aires'],
    latitude: 5.6852,
    longitude: -76.6559,
    city: 'Quibdó',
    neighbourhood: 'Buenos Aires',
  },
  {
    shortName: 'Barrio El Reposo',
    displayName: 'Barrio El Reposo, Quibdó, Chocó',
    keywords: ['reposo', 'el reposo'],
    latitude: 5.6824,
    longitude: -76.6531,
    city: 'Quibdó',
    neighbourhood: 'El Reposo',
  },
  {
    shortName: 'Barrio César Conto',
    displayName: 'Barrio César Conto, Quibdó, Chocó',
    keywords: ['cesar conto', 'conto'],
    latitude: 5.6958,
    longitude: -76.6552,
    city: 'Quibdó',
    neighbourhood: 'César Conto',
  },
  {
    shortName: 'Barrio Pandeyuca',
    displayName: 'Barrio Pandeyuca, Quibdó, Chocó',
    keywords: ['pandeyuca', 'pan de yuca'],
    latitude: 5.6912,
    longitude: -76.6581,
    city: 'Quibdó',
    neighbourhood: 'Pandeyuca',
  },
  {
    shortName: 'Barrio Zona Minera',
    displayName: 'Barrio Zona Minera, Quibdó, Chocó',
    keywords: ['zona minera', 'minera'],
    latitude: 5.6809,
    longitude: -76.6498,
    city: 'Quibdó',
    neighbourhood: 'Zona Minera',
  },
  {
    shortName: 'SENA Regional Chocó',
    displayName: 'SENA Regional Chocó, Carrera 1 # 28-71, Quibdó, Chocó',
    keywords: ['sena', 'sena choco', 'carrera 1'],
    latitude: 5.6969,
    longitude: -76.6617,
    city: 'Quibdó',
    neighbourhood: 'Centro',
  },
  {
    shortName: 'Alcaldía de Quibdó / Gobernación del Chocó',
    displayName: 'Alcaldía de Quibdó y Gobernación del Chocó, Calle 24, Centro, Quibdó',
    keywords: ['alcaldia', 'gobernacion', 'calle 24', 'centro'],
    latitude: 5.6916,
    longitude: -76.6606,
    city: 'Quibdó',
    neighbourhood: 'Centro',
  },
];

const searchLocalQuibdoCatalog = (
  query: string,
  nearLocation?: GeoPoint | null
): GeocodingSuggestion[] => {
  // Solo activar catálogo local si el usuario está en Quibdó (o sin GPS definido aún) o mencionó Quibdó
  const clean = stripAccents(query);
  const mentionsQuibdo = clean.includes('quibdo');
  const distToQuibdo = nearLocation ? haversineKm(nearLocation, DEFAULT_CITY_CENTER) : 0;

  if (!mentionsQuibdo && distToQuibdo > 35) {
    return [];
  }

  const tokens = clean
    .replace(/quibdo|choco|colombia/g, '')
    .split(/[\s,.-]+/)
    .filter((t) => t.length >= 2);

  if (tokens.length === 0) return [];

  const scored: Array<{ entry: LocalPoiEntry; score: number }> = [];

  for (const entry of QUIBDO_LOCAL_POIS) {
    const haystack = stripAccents(
      `${entry.shortName} ${entry.displayName} ${entry.neighbourhood} ${entry.keywords.join(' ')}`
    );
    let score = 0;

    if (haystack.includes(clean)) score += 100;
    if (stripAccents(entry.shortName).startsWith(clean)) score += 60;

    let matchedTokens = 0;
    const wordsInHaystack = haystack.split(/[\s,.-]+/).filter(Boolean);
    for (const token of tokens) {
      const exactKeyword = entry.keywords.some((k) => {
        const cleanK = stripAccents(k);
        return cleanK === token || cleanK.split(/\s+/).some((w) => w.startsWith(token));
      });
      const wordPrefixMatch = wordsInHaystack.some((w) => w.startsWith(token));

      if (exactKeyword) {
        score += 35;
        matchedTokens++;
      } else if (wordPrefixMatch) {
        score += 22;
        matchedTokens++;
      }
    }

    // Si el usuario escribió 2 o más palabras (ej. "Cristo Rey"), exigir que coincidan todas
    const requiredMatches = tokens.length >= 2 ? tokens.length : 1;
    if (matchedTokens >= requiredMatches && score > 0) {
      if (matchedTokens === tokens.length) score += 40;
      scored.push({ entry, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, 6).map(({ entry }) => ({
    shortName: entry.shortName,
    displayName: entry.displayName,
    latitude: entry.latitude,
    longitude: entry.longitude,
    city: entry.city,
    neighbourhood: entry.neighbourhood,
    distanceKm: nearLocation
      ? Number(haversineKm(nearLocation, { latitude: entry.latitude, longitude: entry.longitude }).toFixed(2))
      : undefined,
    source: 'LOCAL' as const,
  }));
};

const fetchPhoton = async (
  query: string,
  nearLocation?: GeoPoint | null,
  strictLocalBox = false
): Promise<GeocodingSuggestion[]> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3800);

  try {
    let url = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&lang=es&limit=12`;

    if (nearLocation) {
      url += `&lat=${nearLocation.latitude}&lon=${nearLocation.longitude}`;
      if (strictLocalBox) {
        // ~18 km alrededor del usuario para forzar resultados de su misma ciudad (ej. Quibdó, no Quindío)
        const offset = 0.16;
        const minLon = (nearLocation.longitude - offset).toFixed(4);
        const minLat = (nearLocation.latitude - offset).toFixed(4);
        const maxLon = (nearLocation.longitude + offset).toFixed(4);
        const maxLat = (nearLocation.latitude + offset).toFixed(4);
        url += `&bbox=${minLon},${minLat},${maxLon},${maxLat}`;
      } else {
        // Bounding box de Colombia
        url += `&bbox=-79.1,-4.3,-66.8,13.5`;
      }
    } else {
      url += `&bbox=-79.1,-4.3,-66.8,13.5`;
    }

    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!res.ok) return [];
    const data = (await res.json()) as { features?: any[] };
    if (!Array.isArray(data.features)) return [];

    return data.features
      .map((f: any): GeocodingSuggestion | null => {
        const p = f.properties || {};
        const coords = f.geometry?.coordinates || [0, 0];
        const lon = Number(coords[0]);
        const lat = Number(coords[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || !isInColombia(lat, lon)) return null;
        if (p.countrycode && String(p.countrycode).toUpperCase() !== 'CO') return null;

        const name = p.name || '';
        const street = p.street ? `${p.street}${p.housenumber ? ' #' + p.housenumber : ''}` : '';
        const district = p.district || p.locality || '';
        const city = p.city || p.county || p.state || '';
        const state = p.state || '';

        const shortTitle = street || name || district || 'Lugar encontrado';
        const subtitleParts = [
          name && name !== shortTitle ? name : '',
          district && district !== shortTitle ? district : '',
          city && city !== shortTitle ? city : '',
          state && state !== city ? state : '',
        ].filter(Boolean);

        const fullDisplay = subtitleParts.length > 0 ? `${shortTitle}, ${subtitleParts.join(', ')}` : shortTitle;
        const distanceKm = nearLocation
          ? Number(haversineKm(nearLocation, { latitude: lat, longitude: lon }).toFixed(2))
          : undefined;

        return {
          displayName: fullDisplay,
          shortName: shortTitle,
          latitude: lat,
          longitude: lon,
          city,
          neighbourhood: district,
          distanceKm,
          source: 'PHOTON',
        };
      })
      .filter((x): x is GeocodingSuggestion => x !== null);
  } catch {
    clearTimeout(timeoutId);
    return [];
  }
};

const fetchNominatim = async (
  query: string,
  nearLocation?: GeoPoint | null,
  boundedLocal = false
): Promise<GeocodingSuggestion[]> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    let viewboxParam = '';
    if (nearLocation) {
      const offset = boundedLocal ? 0.16 : 0.45;
      viewboxParam = `&viewbox=${(nearLocation.longitude - offset).toFixed(4)},${(
        nearLocation.latitude + offset
      ).toFixed(4)},${(nearLocation.longitude + offset).toFixed(4)},${(
        nearLocation.latitude - offset
      ).toFixed(4)}${boundedLocal ? '&bounded=1' : ''}`;
    }

    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(
      query
    )}&countrycodes=co&limit=10&addressdetails=1${viewboxParam}&email=${NOMINATIM_EMAIL}`;

    const response = await fetch(url, {
      headers: NOMINATIM_HEADERS,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!response.ok) return [];
    const data = (await response.json()) as any[];
    if (!Array.isArray(data)) return [];

    return data
      .map((item): GeocodingSuggestion | null => {
        const lat = parseFloat(item.lat);
        const lon = parseFloat(item.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || !isInColombia(lat, lon)) return null;

        const addr = item.address || {};
        const road = addr.road || addr.pedestrian || addr.suburb || item.name || '';
        const houseNumber = addr.house_number ? ` #${addr.house_number}` : '';
        const neighborhood = addr.neighbourhood || addr.suburb || addr.quarter || addr.city_district || '';
        const city = addr.city || addr.town || addr.municipality || addr.state || '';

        const short = road
          ? `${road}${houseNumber}${neighborhood && !road.includes(neighborhood) ? ', ' + neighborhood : ''}`
          : item.display_name.split(',')[0];

        const distanceKm = nearLocation
          ? Number(haversineKm(nearLocation, { latitude: lat, longitude: lon }).toFixed(2))
          : undefined;

        return {
          displayName: item.display_name,
          shortName: short || item.display_name,
          latitude: lat,
          longitude: lon,
          city,
          neighbourhood: neighborhood,
          distanceKm,
          source: 'NOMINATIM',
        };
      })
      .filter((x): x is GeocodingSuggestion => x !== null);
  } catch {
    clearTimeout(timeoutId);
    return [];
  }
};

const deduplicateAndSort = (
  items: GeocodingSuggestion[],
  nearLocation?: GeoPoint | null,
  detectedCity?: string | null,
  rawQuery?: string
): GeocodingSuggestion[] => {
  const unique: GeocodingSuggestion[] = [];

  for (const item of items) {
    const isDup = unique.some((existing) => {
      const sameTitle = stripAccents(existing.shortName) === stripAccents(item.shortName);
      const veryClose =
        haversineKm(
          { latitude: existing.latitude, longitude: existing.longitude },
          { latitude: item.latitude, longitude: item.longitude }
        ) < 0.08; // < 80 metros
      return veryClose || (sameTitle && Math.abs(existing.latitude - item.latitude) < 0.01);
    });

    if (!isDup) {
      unique.push(item);
    }
  }

  const normalizedCity = detectedCity ? stripAccents(detectedCity) : '';
  const cleanQuery = rawQuery ? stripAccents(rawQuery) : '';

  return unique.sort((a, b) => {
    // 1. Priorizar coincidencias de la misma ciudad actual (< 25 km)
    const aLocal = (a.distanceKm ?? 999) <= 25 || (normalizedCity && stripAccents(a.city || '').includes(normalizedCity));
    const bLocal = (b.distanceKm ?? 999) <= 25 || (normalizedCity && stripAccents(b.city || '').includes(normalizedCity));
    if (aLocal && !bLocal) return -1;
    if (!aLocal && bLocal) return 1;

    // 2. Priorizar coincidencia exacta en el nombre corto (ej. "Cristo Rey" -> "Barrio Cristo Rey")
    if (cleanQuery) {
      const aExact = stripAccents(a.shortName).includes(cleanQuery) ? 1 : 0;
      const bExact = stripAccents(b.shortName).includes(cleanQuery) ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
    }

    // 3. Priorizar catálogo local curado sobre OSM genérico
    if (a.source === 'LOCAL' && b.source !== 'LOCAL') return -1;
    if (b.source === 'LOCAL' && a.source !== 'LOCAL') return 1;

    // 4. Ordenar por distancia real más cercana al usuario
    if (nearLocation) {
      return (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999);
    }
    return 0;
  });
};

export const geocodingService = {
  getCachedCity(): DetectedCityInfo | null {
    if (detectedCityCache) return detectedCityCache;
    const stored = appStorage.getJSON<DetectedCityInfo>('last_detected_city');
    if (stored) detectedCityCache = stored;
    return detectedCityCache;
  },

  /**
   * Detecta la ciudad actual del usuario a partir de sus coordenadas GPS (ej. Quibdó, Chocó)
   * para contextualizar todas las búsquedas automáticamente.
   */
  async detectCurrentCity(point: GeoPoint): Promise<DetectedCityInfo | null> {
    if (
      detectedCityCache &&
      haversineKm(point, { latitude: detectedCityCache.latitude, longitude: detectedCityCache.longitude }) < 5
    ) {
      return detectedCityCache;
    }

    // Atajo instantáneo si está en Quibdó
    if (haversineKm(point, DEFAULT_CITY_CENTER) < 18) {
      detectedCityCache = {
        city: 'Quibdó',
        state: 'Chocó',
        latitude: point.latitude,
        longitude: point.longitude,
      };
      appStorage.setJSON('last_detected_city', detectedCityCache);
      return detectedCityCache;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);
      const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${point.latitude}&lon=${point.longitude}&addressdetails=1&email=${NOMINATIM_EMAIL}`;
      const res = await fetch(url, { headers: NOMINATIM_HEADERS, signal: controller.signal });
      clearTimeout(timeoutId);
      if (res.ok) {
        const data = await res.json();
        const addr = data.address || {};
        const city = addr.city || addr.town || addr.municipality || addr.county || '';
        const state = addr.state || '';
        if (city) {
          detectedCityCache = {
            city,
            state,
            latitude: point.latitude,
            longitude: point.longitude,
          };
          appStorage.setJSON('last_detected_city', detectedCityCache);
          return detectedCityCache;
        }
      }
    } catch {
      // Fallback silencioso
    }
    return this.getCachedCity();
  },

  /**
   * Búsqueda inteligente de direcciones y lugares en Colombia (Costo $0):
   * - Fase 1: Estrictamente local (catálogo de ciudad + Photon bbox ~18km + Nominatim bounded en tu ciudad).
   * - Fase 2: Solo si no hay suficientes resultados locales, amplía al resto de Colombia ordenado por distancia real.
   */
  async searchAddress(query: string, nearLocation?: GeoPoint | null): Promise<GeocodingSuggestion[]> {
    const trimmed = query.trim();
    if (trimmed.length < 3) return [];

    const anchor = nearLocation || DEFAULT_CITY_CENTER;
    const normalized = normalizeColombianAddress(trimmed);
    const locKey = `${anchor.latitude.toFixed(2)},${anchor.longitude.toFixed(2)}`;
    const cacheKey = `${stripAccents(normalized)}@${locKey}`;

    if (geocodeCache.has(cacheKey)) {
      return geocodeCache.get(cacheKey)!;
    }

    const cachedCity = this.getCachedCity();
    const cityName =
      cachedCity && haversineKm(anchor, { latitude: cachedCity.latitude, longitude: cachedCity.longitude }) < 35
        ? cachedCity.city
        : haversineKm(anchor, DEFAULT_CITY_CENTER) < 35
        ? 'Quibdó'
        : null;

    // 1. Catálogo local instantáneo (barrios, iglesias, hospitales, universidades locales)
    const localCatalogResults = searchLocalQuibdoCatalog(normalized, anchor);

    // Construir consulta contextualizada con la ciudad actual si el usuario no la escribió explícitamente
    const hasCityInQuery = cityName ? stripAccents(normalized).includes(stripAccents(cityName)) : false;
    const cityContextualQuery = cityName && !hasCityInQuery ? `${normalized}, ${cityName}` : normalized;

    // 2. FASE 1 (LOCAL ESTRICTA ~18 km): Photon bbox local + Nominatim bounded local en paralelo
    const [photonLocal, nominatimLocal] = await Promise.all([
      fetchPhoton(normalized, anchor, true),
      fetchNominatim(cityContextualQuery, anchor, true),
    ]);

    let combined = deduplicateAndSort(
      [...localCatalogResults, ...photonLocal, ...nominatimLocal],
      anchor,
      cityName,
      normalized
    );

    // 3. FASE 2 (RESPALDO COLOMBIA): Solo si la búsqueda local dio menos de 3 resultados
    if (combined.length < 3) {
      const [photonCountry, nominatimCountry] = await Promise.all([
        fetchPhoton(cityContextualQuery, anchor, false),
        fetchNominatim(normalized, anchor, false),
      ]);
      combined = deduplicateAndSort(
        [...combined, ...photonCountry, ...nominatimCountry],
        anchor,
        cityName,
        normalized
      );
    }

    const finalResults = combined.slice(0, 10);
    if (finalResults.length > 0) {
      geocodeCache.set(cacheKey, finalResults);
    }
    return finalResults;
  },

  /**
   * Geocodificación inversa: de coordenadas GPS a dirección legible
   */
  async reverseGeocode(point: GeoPoint): Promise<string> {
    // 1. Photon Reverse
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);

      const url = `https://photon.komoot.io/reverse?lat=${point.latitude}&lon=${point.longitude}`;
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        const p = data.features?.[0]?.properties;
        if (p) {
          const street = p.street ? `${p.street}${p.housenumber ? ' #' + p.housenumber : ''}` : '';
          const name = p.name || '';
          const district = p.district || '';
          const city = p.city || p.locality || p.county || '';
          const title = street || name || district || city;
          if (title) {
            const parts = [title, district && district !== title ? district : '', city && city !== title ? city : ''].filter(Boolean);
            return parts.join(', ');
          }
        }
      }
    } catch {
      // Fallback a Nominatim
    }

    // 2. Nominatim Reverse
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);

      const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${point.latitude}&lon=${point.longitude}&addressdetails=1&email=${NOMINATIM_EMAIL}`;
      const response = await fetch(url, {
        headers: NOMINATIM_HEADERS,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (response.ok) {
        const data = await response.json();
        const addr = data.address || {};
        const road = addr.road || addr.pedestrian || addr.neighbourhood || addr.suburb || '';
        const house = addr.house_number ? ` #${addr.house_number}` : '';
        const city = addr.city || addr.town || addr.municipality || '';
        if (road) return `${road}${house}${city ? ', ' + city : ''}`;
        return (
          data.display_name?.split(',').slice(0, 2).join(',') ||
          `Punto (${point.latitude.toFixed(4)}, ${point.longitude.toFixed(4)})`
        );
      }
    } catch {
      // Fallback
    }

    return `Ubicación (${point.latitude.toFixed(4)}, ${point.longitude.toFixed(4)})`;
  },
};
