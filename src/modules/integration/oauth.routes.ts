import { Request, Response, Router } from "express";
import { env } from "../../config/env";
import { asyncHandler } from "../../utils/asyncHandler";
import { handleCallback } from "./meta.service";

/**
 * Where the browser lands after Facebook. Necessarily public: the redirect is a top-level
 * navigation initiated by Facebook, carrying no cookie, header or session of ours. What proves
 * the request is genuine is the signed `state` — see meta.service.
 *
 * Nothing is rendered here. The result is handed back to the app as query parameters on a
 * redirect, so the user returns to the screen they left rather than to a bare API response.
 */
const router = Router();

function backToApp(res: Response, params: Record<string, string>): void {
  const query = new URLSearchParams(params).toString();
  res.redirect(`${env.clientUrl}/leads/integrations?${query}`);
}

router.get(
  "/meta/callback",
  asyncHandler(async (req: Request, res: Response) => {
    const { code, state, error, error_description: description } = req.query as Record<string, string>;

    // The person pressed Cancel on Facebook's consent screen. Not a failure worth an error page.
    if (error) {
      backToApp(res, {
        meta: "cancelled",
        reason: description || "Facebook access was not granted",
      });
      return;
    }

    if (!code || !state) {
      backToApp(res, { meta: "error", reason: "Facebook returned an incomplete response" });
      return;
    }

    try {
      const result = await handleCallback(code, state);
      // The page list is fetched fresh by the app rather than passed through the URL — page
      // names in a query string would be both ugly and needlessly public in browser history.
      backToApp(res, {
        meta: "connected",
        account: result.accountName,
        pages: String(result.pages.length),
      });
    } catch (err) {
      backToApp(res, {
        meta: "error",
        reason: err instanceof Error ? err.message : "Could not complete the Facebook connection",
      });
    }
  })
);

export default router;
