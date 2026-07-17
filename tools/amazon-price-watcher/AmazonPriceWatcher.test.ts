import { describe, expect, it } from "vitest";
import {
  addToCartUrl,
  extractListPrice,
  extractPrice,
  extractTitle,
  looksLikeCaptcha,
  parsePriceString,
  productUrl,
} from "./amazon";
import {
  DEFAULT_DETECTOR_CONFIG,
  evaluate,
  median,
  PriceObservation,
  referencePrice,
} from "./detector";

function history(...prices: number[]): PriceObservation[] {
  return prices.map((price, i) => ({ timestamp: i * 1000, price }));
}

describe("median", () => {
  it("returns the middle value for odd-length input", () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  it("averages the two middle values for even-length input", () => {
    expect(median([1, 2, 3, 10])).toBe(2.5);
  });

  it("throws on empty input", () => {
    expect(() => median([])).toThrow();
  });
});

describe("referencePrice", () => {
  it("uses the history median when enough points exist", () => {
    const ref = referencePrice(history(100, 101, 99, 100, 102), 250, 5);
    expect(ref).toEqual({ value: 100, source: "history" });
  });

  it("falls back to the list price with insufficient history", () => {
    const ref = referencePrice(history(100, 101), 250, 5);
    expect(ref).toEqual({ value: 250, source: "listPrice" });
  });

  it("returns null with no history and no list price", () => {
    expect(referencePrice([], undefined, 5)).toBeNull();
  });

  it("ignores non-positive prices in history", () => {
    const ref = referencePrice(history(0, -5, 100), 200, 3);
    expect(ref).toEqual({ value: 200, source: "listPrice" });
  });
});

describe("evaluate", () => {
  const config = DEFAULT_DETECTOR_CONFIG;

  it("flags a PRICE_ERROR on a huge drop vs the usual price", () => {
    const v = evaluate(
      29.99,
      undefined,
      history(100, 99, 101, 100, 100),
      config,
    );
    expect(v.level).toBe("PRICE_ERROR");
    expect(v.referenceSource).toBe("history");
    expect(v.discountPct).toBeCloseTo(70.01, 1);
  });

  it("flags a DEAL on a moderate drop", () => {
    const v = evaluate(55, undefined, history(100, 99, 101, 100, 100), config);
    expect(v.level).toBe("DEAL");
  });

  it("stays silent on a small drop", () => {
    const v = evaluate(90, undefined, history(100, 99, 101, 100, 100), config);
    expect(v.level).toBe("NONE");
  });

  it("stays silent when the price went up", () => {
    const v = evaluate(120, undefined, history(100, 99, 101, 100, 100), config);
    expect(v.level).toBe("NONE");
    expect(v.discountPct).toBeNull();
  });

  it("stays silent with no reference at all", () => {
    const v = evaluate(9.99, undefined, [], config);
    expect(v.level).toBe("NONE");
  });

  it("uses the list price before history accumulates, and says so", () => {
    const v = evaluate(20, 100, history(21), config);
    expect(v.level).toBe("PRICE_ERROR");
    expect(v.referenceSource).toBe("listPrice");
    expect(v.reasons.some((r) => r.includes("list price"))).toBe(true);
  });

  it("respects a user target price as a DEAL trigger", () => {
    const v = evaluate(45, undefined, [], { ...config, targetPrice: 50 });
    expect(v.level).toBe("DEAL");
  });

  it("does not downgrade a PRICE_ERROR to DEAL via target price", () => {
    const v = evaluate(10, undefined, history(100, 100, 100, 100, 100), {
      ...config,
      targetPrice: 50,
    });
    expect(v.level).toBe("PRICE_ERROR");
  });

  it("rejects invalid prices", () => {
    expect(evaluate(0, 100, history(100), config).level).toBe("NONE");
    expect(evaluate(NaN, 100, history(100), config).level).toBe("NONE");
  });
});

describe("parsePriceString", () => {
  it("parses French-style prices", () => {
    expect(parsePriceString("1 234,56 €")).toBe(1234.56);
    expect(parsePriceString("129,00€")).toBe(129);
  });

  it("parses US-style prices", () => {
    expect(parsePriceString("$1,234.56")).toBe(1234.56);
    expect(parsePriceString("59.99")).toBe(59.99);
  });

  it("parses German-style prices with dot thousands separator", () => {
    expect(parsePriceString("1.234,56 €")).toBe(1234.56);
  });

  it("returns null for garbage", () => {
    expect(parsePriceString("")).toBeNull();
    expect(parsePriceString("N/A")).toBeNull();
  });
});

describe("HTML extraction", () => {
  it("extracts the price from an embedded JSON blob", () => {
    expect(extractPrice(`..."priceAmount":349.99,...`)).toBe(349.99);
  });

  it("extracts the price from the priceToPay block", () => {
    const html = `<span class="a-price priceToPay"><span class="a-offscreen">349,99&nbsp;€</span></span>`;
    expect(extractPrice(html)).toBe(349.99);
  });

  it("extracts the price from whole+fraction spans", () => {
    const html = `<span class="a-price-whole">1 349<span class="a-price-decimal">,</span></span><span class="a-price-fraction">95</span>`;
    expect(extractPrice(html)).toBe(1349.95);
  });

  it("returns null when no price is present", () => {
    expect(
      extractPrice("<html><body>Currently unavailable</body></html>"),
    ).toBeNull();
  });

  it("extracts the strike-through list price", () => {
    const html = `<span class="a-price a-text-price"><span class="a-offscreen">499,00&nbsp;€</span></span>`;
    expect(extractListPrice(html)).toBe(499);
  });

  it("extracts and decodes the product title", () => {
    const html = `<span id="productTitle" class="a-size-large">  Console PS5 &amp; manette  <`;
    expect(extractTitle(html)).toBe("Console PS5 & manette");
  });

  it("detects captcha pages", () => {
    expect(looksLikeCaptcha(`<form action="/errors/validateCaptcha">`)).toBe(
      true,
    );
    expect(looksLikeCaptcha(`<div id="productTitle">ok</div>`)).toBe(false);
  });
});

describe("URLs", () => {
  it("builds product and add-to-cart URLs", () => {
    expect(productUrl("amazon.fr", "B0CHX1W1XY")).toBe(
      "https://www.amazon.fr/dp/B0CHX1W1XY",
    );
    expect(addToCartUrl("amazon.fr", "B0CHX1W1XY")).toBe(
      "https://www.amazon.fr/gp/aws/cart/add.html?ASIN.1=B0CHX1W1XY&Quantity.1=1",
    );
  });
});
