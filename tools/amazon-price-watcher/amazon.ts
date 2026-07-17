/**
 * Amazon product-page fetching and price parsing.
 *
 * Amazon has no free public price API, so this fetches the public product
 * page and extracts the price with several fallback strategies. Scraping is
 * fragile by nature: on failure we return a structured error instead of
 * throwing, and the watcher backs off politely when Amazon serves a captcha.
 */

export interface ProductSnapshot {
  ok: true;
  asin: string;
  title: string | null;
  /** Buy-box price in the marketplace currency */
  price: number;
  /** Strike-through / list price, if shown */
  listPrice?: number;
  url: string;
}

export interface FetchFailure {
  ok: false;
  asin: string;
  /** "captcha" means Amazon is rate-limiting us — back off. */
  kind: "captcha" | "http" | "no-price" | "network";
  detail: string;
}

export type FetchResult = ProductSnapshot | FetchFailure;

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

export function productUrl(marketplace: string, asin: string): string {
  return `https://www.${marketplace}/dp/${asin}`;
}

/** One-click "add to cart" URL — lands the item straight in the user's cart. */
export function addToCartUrl(marketplace: string, asin: string): string {
  return `https://www.${marketplace}/gp/aws/cart/add.html?ASIN.1=${asin}&Quantity.1=1`;
}

/**
 * Parse a localized price string like "1 234,56 €", "€1.234,56",
 * "$1,234.56" or "129,00" into a number. Returns null when unparsable.
 */
export function parsePriceString(raw: string): number | null {
  const cleaned = raw.replace(/[^\d.,]/g, "");
  if (cleaned.length === 0) return null;

  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  let normalized: string;
  if (lastComma > lastDot) {
    // comma is the decimal separator (fr/de style): drop dots, comma -> dot
    normalized = cleaned.replace(/\./g, "").replace(",", ".");
  } else if (lastDot > lastComma) {
    // dot is the decimal separator (us/uk style): drop commas
    normalized = cleaned.replace(/,/g, "");
  } else {
    normalized = cleaned;
  }
  const value = Number.parseFloat(normalized);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

export function looksLikeCaptcha(html: string): boolean {
  return (
    html.includes("/errors/validateCaptcha") ||
    html.includes("api-services-support@amazon.com") ||
    /captcha/i.test(html.slice(0, 4000))
  );
}

/** Extract the buy-box price from raw product-page HTML. */
export function extractPrice(html: string): number | null {
  // Strategy 1: JSON blobs embedded in the page (most stable when present)
  const jsonPrice = html.match(/"priceAmount"\s*:\s*([0-9]+(?:\.[0-9]+)?)/);
  if (jsonPrice) {
    const v = Number.parseFloat(jsonPrice[1]);
    if (Number.isFinite(v) && v > 0) return v;
  }

  // Strategy 2: the buy-box "price to pay" block's hidden a-offscreen span
  const priceToPay = html.match(
    /class="[^"]*(?:priceToPay|apexPriceToPay)[^"]*"[\s\S]{0,400}?class="a-offscreen"[^>]*>([^<]+)</,
  );
  if (priceToPay) {
    const v = parsePriceString(decodeEntities(priceToPay[1]));
    if (v !== null) return v;
  }

  // Strategy 3: whole + fraction spans
  const whole = html.match(
    /class="a-price-whole"[^>]*>([\d\s.,\u00a0\u202f]+)</,
  );
  if (whole) {
    const fraction = html.match(/class="a-price-fraction"[^>]*>(\d{1,2})</);
    const wholeDigits = whole[1].replace(/[^\d]/g, "");
    const v = Number.parseFloat(
      `${wholeDigits}.${fraction ? fraction[1] : "0"}`,
    );
    if (Number.isFinite(v) && v > 0) return v;
  }

  // Strategy 4: first a-offscreen price anywhere in the buy box region
  const offscreen = html.match(/class="a-offscreen"[^>]*>([^<]{1,30})</);
  if (offscreen) {
    const v = parsePriceString(decodeEntities(offscreen[1]));
    if (v !== null) return v;
  }

  return null;
}

/** Extract the strike-through / list price ("basis price"), if shown. */
export function extractListPrice(html: string): number | null {
  const basis = html.match(
    /class="[^"]*(?:basisPrice|a-text-price)[^"]*"[\s\S]{0,300}?class="a-offscreen"[^>]*>([^<]+)</,
  );
  if (basis) {
    const v = parsePriceString(decodeEntities(basis[1]));
    if (v !== null) return v;
  }
  return null;
}

export function extractTitle(html: string): string | null {
  const m = html.match(/id="productTitle"[^>]*>([\s\S]{1,500}?)</);
  return m ? decodeEntities(m[1].trim()) : null;
}

export async function fetchProduct(
  marketplace: string,
  asin: string,
  acceptLanguage: string,
): Promise<FetchResult> {
  const url = productUrl(marketplace, asin);
  let html: string;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": acceptLanguage,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 503 || res.status === 429) {
      return { ok: false, asin, kind: "captcha", detail: `HTTP ${res.status}` };
    }
    if (!res.ok) {
      return { ok: false, asin, kind: "http", detail: `HTTP ${res.status}` };
    }
    html = await res.text();
  } catch (err) {
    return { ok: false, asin, kind: "network", detail: String(err) };
  }

  if (looksLikeCaptcha(html)) {
    return { ok: false, asin, kind: "captcha", detail: "captcha page served" };
  }

  const price = extractPrice(html);
  if (price === null) {
    return {
      ok: false,
      asin,
      kind: "no-price",
      detail: "no price found on page (out of stock or layout change)",
    };
  }

  return {
    ok: true,
    asin,
    title: extractTitle(html),
    price,
    listPrice: extractListPrice(html) ?? undefined,
    url,
  };
}
