import { floatval, isNumeric } from '../php/php';

/**
 * The legacy great-circle distance in km, rounded to 2 decimals, exactly as
 * the PHP queries wrote it:
 * ROUND((6371 * 2 * ASIN(SQRT(POWER(SIN((lat - abs(t.lat)) * pi()/180/2), 2)
 *   + COS(lat * pi()/180) * COS(abs(t.lat) * pi()/180) * POWER(SIN((lng - t.lng) * pi()/180/2), 2)))), 2)
 * The PHP version pasted the coordinates into the SQL; here they are bound.
 */
export function distanceSql(latColumn: string, lngColumn: string): string {
  return (
    `ROUND((6371 * 2 * ASIN(SQRT( POWER(SIN((? -abs(${latColumn}))*pi()/180/2),2)` +
    `+COS(?*pi()/180 )*COS(abs(${latColumn})*pi()/180) *POWER(SIN((?-${lngColumn})*pi()/180/2), 2)))),2)`
  );
}

/**
 * Bindings for distanceSql(): [lat, lat, lng] as numbers. PHP pasted the raw
 * values into the SQL, so a missing or non-numeric coordinate made MySQL
 * reject the query (a 500); that is kept here instead of silently using 0.
 */
export function distanceBindings(latitude: unknown, longitude: unknown): number[] {
  if (!isNumeric(latitude) || !isNumeric(longitude)) {
    throw new Error(`Invalid SQL: non-numeric coordinates (${String(latitude)}, ${String(longitude)})`);
  }
  const lat = floatval(latitude);
  const lng = floatval(longitude);
  return [lat, lat, lng];
}
