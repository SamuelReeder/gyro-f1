/**
 * A key or a short stick has far less travel than a physical wheel. Reduce
 * its rack travel smoothly above hairpin speeds. At 230 km/h the available
 * road angle is still ~8 degrees, enough for peak grip and slide recovery.
 * The phone retains the physical steering lock selected in the garage.
 */
export function steeringLimit(speedKmh: number): number {
  const x = Math.max(0, Math.min(1, (speedKmh - 35) / 195));
  return 1 - 0.62 * x * x * (3 - 2 * x);
}
