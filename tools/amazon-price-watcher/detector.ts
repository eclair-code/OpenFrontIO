/**
 * Pure price-error detection logic. No I/O — fully unit-testable.
 *
 * A "price error" is a price so far below the product's usual price that it
 * is likely a listing mistake. To avoid false positives we compare against
 * the median of our own observed history first, and only fall back to the
 * (often inflated) list/strike-through price when we have no history yet.
 */

export interface PriceObservation {
  /** Unix ms timestamp of the observation */
  timestamp: number;
  /** Observed buy-box price */
  price: number;
  /** Strike-through / list price shown on the page, if any */
  listPrice?: number;
}

export interface DetectorConfig {
  /** Discount (%) vs reference price to flag a good deal. Default 40. */
  dealThresholdPct: number;
  /** Discount (%) vs reference price to flag a probable price ERROR. Default 70. */
  errorThresholdPct: number;
  /** Observations required before the history median is trusted. Default 5. */
  minHistoryPoints: number;
  /** Optional per-product target: any price at or below this is at least a DEAL. */
  targetPrice?: number;
}

export const DEFAULT_DETECTOR_CONFIG: DetectorConfig = {
  dealThresholdPct: 40,
  errorThresholdPct: 70,
  minHistoryPoints: 5,
};

export type AlertLevel = "PRICE_ERROR" | "DEAL" | "NONE";

export interface Verdict {
  level: AlertLevel;
  currentPrice: number;
  /** Price the discount was computed against (null when none available) */
  referencePrice: number | null;
  /** Where the reference came from */
  referenceSource: "history" | "listPrice" | null;
  /** Discount vs reference, in percent (null when no reference) */
  discountPct: number | null;
  /** Human-readable explanations of the decision */
  reasons: string[];
}

export function median(values: number[]): number {
  if (values.length === 0) {
    throw new Error("median of empty array");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Pick the reference price used to measure the discount.
 * History median (when we have enough points) beats the page's list price,
 * because sellers routinely inflate list prices.
 */
export function referencePrice(
  history: PriceObservation[],
  listPrice: number | undefined,
  minHistoryPoints: number,
): { value: number; source: "history" | "listPrice" } | null {
  const validHistory = history.filter((o) => o.price > 0);
  if (validHistory.length >= minHistoryPoints) {
    return {
      value: median(validHistory.map((o) => o.price)),
      source: "history",
    };
  }
  if (listPrice !== undefined && listPrice > 0) {
    return { value: listPrice, source: "listPrice" };
  }
  return null;
}

export function evaluate(
  currentPrice: number,
  listPrice: number | undefined,
  history: PriceObservation[],
  config: DetectorConfig,
): Verdict {
  const reasons: string[] = [];

  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return {
      level: "NONE",
      currentPrice,
      referencePrice: null,
      referenceSource: null,
      discountPct: null,
      reasons: ["invalid or unparsable current price"],
    };
  }

  const ref = referencePrice(history, listPrice, config.minHistoryPoints);
  let discountPct: number | null = null;
  let level: AlertLevel = "NONE";

  if (ref !== null && ref.value > currentPrice) {
    discountPct = ((ref.value - currentPrice) / ref.value) * 100;

    if (discountPct >= config.errorThresholdPct) {
      level = "PRICE_ERROR";
      reasons.push(
        `price is ${discountPct.toFixed(1)}% below the ${ref.source === "history" ? "usual (median) price" : "list price"} of ${ref.value.toFixed(2)}`,
      );
      if (ref.source === "listPrice") {
        reasons.push(
          "reference is the page's list price (no history yet) — list prices are often inflated, double-check before buying",
        );
      }
    } else if (discountPct >= config.dealThresholdPct) {
      level = "DEAL";
      reasons.push(
        `price is ${discountPct.toFixed(1)}% below the reference price of ${ref.value.toFixed(2)}`,
      );
    }
  }

  if (
    config.targetPrice !== undefined &&
    currentPrice <= config.targetPrice &&
    level === "NONE"
  ) {
    level = "DEAL";
    reasons.push(
      `price ${currentPrice.toFixed(2)} is at or below your target of ${config.targetPrice.toFixed(2)}`,
    );
  }

  return {
    level,
    currentPrice,
    referencePrice: ref?.value ?? null,
    referenceSource: ref?.source ?? null,
    discountPct,
    reasons,
  };
}
