export interface LatLng {
  lat: number;
  lng: number;
}

export interface GeoPoint {
  type: 'Point';
  /** GeoJSON order: [longitude, latitude] */
  coordinates: [number, number];
}

/** How far a ride's start/end may be from the searcher's start/end. */
export const SEARCH_RADIUS_KM = 30;

/** Earth's radius as MongoDB uses it for $centerSphere (km). */
export const EARTH_RADIUS_KM = 6378.1;

export const toPoint = ({ lat, lng }: LatLng): GeoPoint => ({
  type: 'Point',
  coordinates: [lng, lat],
});

export function isValidLatLng(p: Partial<LatLng>): p is LatLng {
  return (
    typeof p.lat === 'number' &&
    typeof p.lng === 'number' &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    Math.abs(p.lat) <= 90 &&
    Math.abs(p.lng) <= 180
  );
}

/** Great-circle distance in km (haversine), rounded to 0.1 km. */
export function distanceKm(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h)) * 10) / 10;
}

/** UTC day window for a "YYYY-MM-DD..." date, matching how rides store rideDate. */
export function utcDayRange(date: string): { start: Date; end: Date } | null {
  const day = date?.split('T')[0];
  const start = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) return null;
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start, end };
}
