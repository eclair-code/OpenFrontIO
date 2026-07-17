/**
 * Alert delivery: console (always), plus optional Discord webhook and
 * ntfy.sh topic (free push notifications on your phone via the ntfy app).
 */

import { addToCartUrl } from "./amazon";
import { Verdict } from "./detector";

export interface AlertContext {
  asin: string;
  marketplace: string;
  label: string;
  title: string | null;
  url: string;
  currency: string;
  verdict: Verdict;
}

export interface NotifyConfig {
  discordWebhookUrl?: string;
  ntfyTopic?: string;
}

function formatMoney(value: number, currency: string): string {
  return `${value.toFixed(2)} ${currency}`;
}

export function formatAlert(ctx: AlertContext): string {
  const { verdict } = ctx;
  const emoji = verdict.level === "PRICE_ERROR" ? "🚨" : "💸";
  const headline =
    verdict.level === "PRICE_ERROR"
      ? "ERREUR DE PRIX PROBABLE"
      : "BONNE AFFAIRE";
  const lines = [
    `${emoji} ${headline} — ${ctx.label}`,
    ctx.title ? `Produit : ${ctx.title}` : null,
    `Prix actuel : ${formatMoney(verdict.currentPrice, ctx.currency)}`,
    verdict.referencePrice !== null
      ? `Prix de référence : ${formatMoney(verdict.referencePrice, ctx.currency)} (${verdict.referenceSource === "history" ? "médiane observée" : "prix barré affiché"})`
      : null,
    verdict.discountPct !== null
      ? `Réduction : -${verdict.discountPct.toFixed(1)}%`
      : null,
    `Page produit : ${ctx.url}`,
    `Ajouter au panier (1 clic) : ${addToCartUrl(ctx.marketplace, ctx.asin)}`,
    ...verdict.reasons.map((r) => `  • ${r}`),
  ];
  return lines.filter((l): l is string => l !== null).join("\n");
}

async function sendDiscord(webhookUrl: string, message: string): Promise<void> {
  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: message.slice(0, 1900) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Discord webhook returned HTTP ${res.status}`);
  }
}

async function sendNtfy(topic: string, ctx: AlertContext): Promise<void> {
  const message = formatAlert(ctx);
  const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
    method: "POST",
    headers: {
      Title:
        ctx.verdict.level === "PRICE_ERROR"
          ? `Erreur de prix: ${ctx.label}`
          : `Bonne affaire: ${ctx.label}`,
      Priority: ctx.verdict.level === "PRICE_ERROR" ? "urgent" : "high",
      Click: ctx.url,
      Tags: ctx.verdict.level === "PRICE_ERROR" ? "rotating_light" : "moneybag",
    },
    body: message,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`ntfy returned HTTP ${res.status}`);
  }
}

export async function notify(
  config: NotifyConfig,
  ctx: AlertContext,
): Promise<void> {
  const message = formatAlert(ctx);
  console.log(`\n${"=".repeat(60)}\n${message}\n${"=".repeat(60)}\n`);

  const deliveries: Promise<void>[] = [];
  if (config.discordWebhookUrl) {
    deliveries.push(sendDiscord(config.discordWebhookUrl, message));
  }
  if (config.ntfyTopic) {
    deliveries.push(sendNtfy(config.ntfyTopic, ctx));
  }
  const results = await Promise.allSettled(deliveries);
  for (const r of results) {
    if (r.status === "rejected") {
      console.error(`[notify] delivery failed: ${r.reason}`);
    }
  }
}
