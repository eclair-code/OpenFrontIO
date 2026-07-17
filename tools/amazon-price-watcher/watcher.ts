/**
 * Amazon price-error watcher — main loop.
 *
 * Usage:
 *   npx tsx tools/amazon-price-watcher/watcher.ts [path/to/config.json]
 *   npx tsx tools/amazon-price-watcher/watcher.ts --once   # single pass, then exit
 *
 * See config.example.json and README.md in this directory.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { fetchProduct } from "./amazon";
import {
  DEFAULT_DETECTOR_CONFIG,
  evaluate,
  PriceObservation,
} from "./detector";
import { AlertContext, notify } from "./notify";

const ProductSchema = z.object({
  asin: z.string().regex(/^[A-Z0-9]{10}$/, "ASIN must be 10 chars (A-Z, 0-9)"),
  label: z.string(),
  targetPrice: z.number().positive().optional(),
});

const ConfigSchema = z.object({
  marketplace: z.string().default("amazon.fr"),
  currency: z.string().default("EUR"),
  acceptLanguage: z.string().default("fr-FR,fr;q=0.9"),
  checkIntervalMinutes: z.number().min(5).default(30),
  delayBetweenProductsSeconds: z.number().min(3).default(10),
  dealThresholdPct: z.number().min(1).max(99).default(40),
  errorThresholdPct: z.number().min(1).max(99).default(70),
  minHistoryPoints: z.number().int().min(1).default(5),
  /** Don't re-alert for the same product at the same price within this window */
  alertCooldownHours: z.number().min(0).default(6),
  maxHistoryPointsPerProduct: z.number().int().min(10).default(500),
  discordWebhookUrl: z.string().url().optional(),
  ntfyTopic: z.string().optional(),
  products: z.array(ProductSchema).min(1),
});

type Config = z.infer<typeof ConfigSchema>;

interface HistoryFile {
  /** keyed by ASIN */
  observations: Record<string, PriceObservation[]>;
  /** last alert per ASIN, to dedupe */
  lastAlert: Record<string, { timestamp: number; price: number }>;
}

const toolDir = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(toolDir, "data");
const historyPath = path.join(dataDir, "history.json");

function loadConfig(configPath: string): Config {
  if (!fs.existsSync(configPath)) {
    console.error(
      `Config file not found: ${configPath}\n` +
        `Copy config.example.json to config.json and add your products.`,
    );
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    console.error("Invalid config:");
    console.error(z.prettifyError(parsed.error));
    process.exit(1);
  }
  return parsed.data;
}

function loadHistory(): HistoryFile {
  try {
    return JSON.parse(fs.readFileSync(historyPath, "utf8")) as HistoryFile;
  } catch {
    return { observations: {}, lastAlert: {} };
  }
}

function saveHistory(history: HistoryFile): void {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(historyPath, JSON.stringify(history, null, 2));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldSuppressAlert(
  history: HistoryFile,
  asin: string,
  price: number,
  cooldownHours: number,
): boolean {
  const last = history.lastAlert[asin];
  if (!last) return false;
  const samePrice = Math.abs(last.price - price) < 0.01;
  const withinCooldown =
    Date.now() - last.timestamp < cooldownHours * 3_600_000;
  return samePrice && withinCooldown;
}

async function checkAllProducts(
  config: Config,
  history: HistoryFile,
): Promise<void> {
  for (const [i, product] of config.products.entries()) {
    if (i > 0) {
      // Polite pacing with jitter so requests don't look mechanical
      const jitterMs = Math.floor(Math.random() * 4000);
      await sleep(config.delayBetweenProductsSeconds * 1000 + jitterMs);
    }

    const result = await fetchProduct(
      config.marketplace,
      product.asin,
      config.acceptLanguage,
    );

    if (!result.ok) {
      console.warn(
        `[${product.label}] fetch failed (${result.kind}): ${result.detail}`,
      );
      if (result.kind === "captcha") {
        console.warn(
          "Amazon is rate-limiting us — pausing this pass for 10 minutes.",
        );
        await sleep(10 * 60_000);
      }
      continue;
    }

    const observations = history.observations[product.asin] ?? [];
    // Evaluate against history BEFORE recording the new point, so the
    // anomaly doesn't drag its own reference price down.
    const verdict = evaluate(result.price, result.listPrice, observations, {
      ...DEFAULT_DETECTOR_CONFIG,
      dealThresholdPct: config.dealThresholdPct,
      errorThresholdPct: config.errorThresholdPct,
      minHistoryPoints: config.minHistoryPoints,
      targetPrice: product.targetPrice,
    });

    observations.push({
      timestamp: Date.now(),
      price: result.price,
      listPrice: result.listPrice,
    });
    history.observations[product.asin] = observations.slice(
      -config.maxHistoryPointsPerProduct,
    );

    console.log(
      `[${product.label}] ${result.price.toFixed(2)} ${config.currency}` +
        (result.listPrice
          ? ` (prix barré ${result.listPrice.toFixed(2)})`
          : "") +
        ` — ${verdict.level === "NONE" ? "rien à signaler" : verdict.level}`,
    );

    if (verdict.level !== "NONE") {
      if (
        shouldSuppressAlert(
          history,
          product.asin,
          result.price,
          config.alertCooldownHours,
        )
      ) {
        console.log(
          `[${product.label}] alert suppressed (already sent at this price recently)`,
        );
      } else {
        const ctx: AlertContext = {
          asin: product.asin,
          marketplace: config.marketplace,
          label: product.label,
          title: result.title,
          url: result.url,
          currency: config.currency,
          verdict,
        };
        await notify(
          {
            discordWebhookUrl: config.discordWebhookUrl,
            ntfyTopic: config.ntfyTopic,
          },
          ctx,
        );
        history.lastAlert[product.asin] = {
          timestamp: Date.now(),
          price: result.price,
        };
      }
    }

    saveHistory(history);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const once = args.includes("--once");
  const configPath =
    args.find((a) => !a.startsWith("--")) ?? path.join(toolDir, "config.json");

  const config = loadConfig(configPath);
  const history = loadHistory();

  console.log(
    `Watching ${config.products.length} product(s) on ${config.marketplace} ` +
      `every ${config.checkIntervalMinutes} min ` +
      `(deal ≥ ${config.dealThresholdPct}%, price error ≥ ${config.errorThresholdPct}%)`,
  );

  for (;;) {
    const startedAt = Date.now();
    await checkAllProducts(config, history);
    if (once) break;
    const elapsed = Date.now() - startedAt;
    const waitMs = Math.max(
      60_000,
      config.checkIntervalMinutes * 60_000 - elapsed,
    );
    console.log(
      `Pass complete — next check in ${Math.round(waitMs / 60_000)} min.`,
    );
    await sleep(waitMs);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
