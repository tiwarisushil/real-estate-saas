import { Integration } from "../../models/Integration";
import { env } from "../../config/env";
import { importHistory } from "./meta.service";

/**
 * Pulls new Meta leads on a timer, for every organization that has connected a page.
 *
 * There are two ways a lead can reach the CRM, and this is the one that works everywhere:
 *
 *  - The webhook is instant, but Meta will only deliver to a public HTTPS address it can reach.
 *    On a laptop, behind a firewall, or before a tunnel is running, it delivers nothing.
 *  - This poll asks Meta for anything new. It needs no inbound connectivity at all, so it works
 *    on localhost, and it keeps working if a webhook delivery is ever missed.
 *
 * They are complementary rather than alternatives: with both running, the webhook makes leads
 * appear in seconds and the poll is the safety net that catches whatever the webhook dropped.
 * Running both is safe because ingest keys on Meta's own lead id, so the second arrival of the
 * same lead is recognised and discarded.
 */

/** Guards against a slow run overlapping the next tick and doubling the API traffic. */
let running = false;
let timer: NodeJS.Timeout | null = null;

/**
 * How often the loop wakes up. Each organization sets its own interval, so the loop ticks
 * frequently and each tick only acts on the organizations that are actually due. One cheap
 * indexed query a minute is a far better trade than a timer per tenant.
 */
const TICK_MS = 60_000;

/** The interval this organization actually runs at: their choice, or the deployment default. */
export function effectiveSyncMinutes(orgValue: number | null | undefined): number {
  return orgValue ?? env.meta.syncMinutes;
}

/**
 * Deliberately wider than the interval. A lead created a moment before the previous run
 * finished would fall in the gap otherwise, and re-reading a few hours costs nothing because
 * anything already stored is skipped.
 */
const OVERLAP_HOURS = 6;

export interface SyncSummary {
  organizations: number;
  created: number;
  failed: number;
  errors: string[];
}

export async function syncAllOrganizations(): Promise<SyncSummary> {
  const summary: SyncSummary = { organizations: 0, created: 0, failed: 0, errors: [] };

  const connected = await Integration.find({
    provider: "meta",
    isActive: true,
    "connection.externalId": { $ne: null },
    // A dead token produces the same error on every tick — leave it alone until someone
    // reconnects, rather than hammering Meta and refilling the event log with noise.
    "connection.needsReconnect": { $ne: true },
  })
    .select("_id organization syncMinutes connection.lastImportAt")
    .lean();

  for (const row of connected) {
    const orgId = String(row.organization);
    const interval = effectiveSyncMinutes(row.syncMinutes);
    const last = row.connection?.lastImportAt;

    // Switched off for this organization alone.
    if (interval <= 0) continue;

    // Not due yet. Checking here rather than in the query keeps the per-org interval a plain
    // number rather than something the database has to compute against.
    if (last && Date.now() - new Date(last).getTime() < interval * 60_000) continue;

    summary.organizations += 1;

    try {
      const days = last
        ? Math.min(
            90,
            Math.max(1, Math.ceil((Date.now() - new Date(last).getTime()) / 86_400_000) + OVERLAP_HOURS / 24)
          )
        : // Never synced: Meta only keeps 90 days, so that is the whole history there is.
          90;

      const result = await importHistory(orgId, { days });
      summary.created += result.created;
      summary.failed += result.failed;

      if (result.created > 0) {
        console.log(`[meta-sync] ${orgId}: ${result.created} new lead(s)`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      summary.errors.push(`${orgId}: ${message}`);
      console.warn(`[meta-sync] ${orgId} failed: ${message}`);
    }
  }

  return summary;
}

/**
 * Starts the loop. It runs even when the platform default is 0, because an organization can
 * still opt in to polling for itself — the default is a default, not a ceiling.
 */
export function startMetaSync(): void {
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await syncAllOrganizations();
    } catch (err) {
      console.warn("[meta-sync] run failed:", err);
    } finally {
      running = false;
    }
  };

  // A short delay rather than firing at boot: the server should be answering requests before
  // it starts spending time on outbound calls.
  setTimeout(tick, 30_000);
  timer = setInterval(tick, TICK_MS);
  timer.unref?.();
  console.log(
    `[meta-sync] running; default interval ${env.meta.syncMinutes} minute(s), per-organization overrides honoured`
  );
}

export function stopMetaSync(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
