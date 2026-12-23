/** VoyaGo's share of every fare. */
export const PLATFORM_FEE = 0.07;

/**
 * How a payment of `paise` is shared, in rupees: what the passenger paid, what
 * the platform keeps and what the driver earns. Booking writes these to the
 * ledger, and a refund reverses exactly the same amounts.
 */
export function splitFare(paise: number) {
  const total = paise / 100;
  const platform = Math.round(total * PLATFORM_FEE);
  return { total, platform, driver: Math.round(total - platform) };
}
