import { NextFunction, Request, Response } from "express";
import { ApiError } from "../utils/ApiError";

/**
 * A small fixed-window limiter for public endpoints.
 *
 * In-memory on purpose. It is not a defence against a distributed attack — nothing at this
 * layer is — but it does stop the ordinary cases: a script pointed at the signup form, and a
 * frustrated person hammering submit. Anything stronger belongs at the edge (Cloudflare, the
 * host's WAF) rather than in application code.
 *
 * Note this counts per process, so a service running several instances allows the limit per
 * instance. That is an acceptable trade for something with no external dependency.
 */
interface Hit {
  count: number;
  resetAt: number;
}

export function rateLimit(options: { windowMs: number; max: number; message?: string }) {
  const hits = new Map<string, Hit>();

  // Bounded cleanup so a long-running process cannot accumulate one entry per address seen.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, hit] of hits) if (hit.resetAt <= now) hits.delete(key);
  }, options.windowMs);
  sweep.unref?.();

  return (req: Request, res: Response, next: NextFunction): void => {
    // Behind Render/Cloudflare the socket address is the proxy's, so prefer the forwarded one.
    const forwarded = req.headers["x-forwarded-for"];
    const key =
      (typeof forwarded === "string" ? forwarded.split(",")[0].trim() : "") ||
      req.socket.remoteAddress ||
      "unknown";

    const now = Date.now();
    const hit = hits.get(key);

    if (!hit || hit.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    hit.count += 1;
    if (hit.count > options.max) {
      const retryAfter = Math.ceil((hit.resetAt - now) / 1000);
      res.setHeader("Retry-After", String(retryAfter));
      next(
        new ApiError(
          429,
          options.message ?? `Too many attempts. Try again in ${retryAfter} seconds.`
        )
      );
      return;
    }

    next();
  };
}
