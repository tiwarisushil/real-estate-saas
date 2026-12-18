import { Request, Response } from "express";
import { env } from "../../config/env";
import { ApiError } from "../../utils/ApiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as authService from "./auth.service";
import { verifyRefreshToken } from "../../utils/tokens";
import { recordActivity, clientIp, clientUserAgent } from "../../utils/activityLog";
import { User } from "../../models/User";
import { changePasswordSchema, loginSchema, registerSchema } from "./auth.validation";

const REFRESH_COOKIE = "refreshToken";

const refreshCookieOptions = {
  httpOnly: true,
  secure: env.cookie.secure,
  sameSite: env.cookie.sameSite,
  path: "/api/v1/auth",
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

/**
 * Clearing has to repeat the attributes the cookie was set with.
 *
 * A browser will not accept a `SameSite=None` replacement that arrives without `Secure`, so a
 * bare clearCookie leaves the old cookie in place on a cross-site deployment — signing out in
 * one tab and reloading another would restore the session.
 */
const clearCookieOptions = {
  httpOnly: true,
  secure: env.cookie.secure,
  sameSite: env.cookie.sameSite,
  path: "/api/v1/auth",
};

function respondWithAuth(res: Response, result: authService.AuthResult, status = 200) {
  res.cookie(REFRESH_COOKIE, result.refreshToken, refreshCookieOptions);
  res.status(status).json({ accessToken: result.accessToken, user: result.user });
}

export const register = asyncHandler(async (req: Request, res: Response) => {
  const body = registerSchema.parse(req.body);
  const result = await authService.registerOrganization(body);
  respondWithAuth(res, result, 201);
});

export const login = asyncHandler(async (req: Request, res: Response) => {
  const { email, password } = loginSchema.parse(req.body);
  const result = await authService.login(email, password, {
    ip: clientIp(req),
    userAgent: clientUserAgent(req),
  });
  respondWithAuth(res, result);
});

export const refresh = asyncHandler(async (req: Request, res: Response) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) {
    throw new ApiError(401, "Missing refresh token");
  }
  const result = await authService.refreshSession(token);
  respondWithAuth(res, result);
});

export const logout = asyncHandler(async (req: Request, res: Response) => {
  /*
   * This route runs unauthenticated — a "sign out" click has to clear the cookie even if the
   * access token has already expired. The refresh token still identifies who is leaving, so
   * it is decoded best-effort purely for the audit row; an invalid or missing one just means
   * no row is written, never a failed logout.
   */
  const token = req.cookies?.[REFRESH_COOKIE];
  if (token) {
    try {
      const payload = verifyRefreshToken(token);
      const user = await User.findById(payload.sub).select("organization firstName lastName");
      if (user) {
        await recordActivity({
          organization: user.organization ?? null,
          performedBy: user._id,
          module: "auth",
          action: "logout",
          entityId: user._id,
          entityType: "User",
          summary: `${user.firstName} ${user.lastName ?? ""}`.trim() + " signed out",
          ip: clientIp(req),
          userAgent: clientUserAgent(req),
        });
      }
    } catch {
      // Expired or tampered refresh token — logout proceeds regardless.
    }
  }

  res.clearCookie(REFRESH_COOKIE, clearCookieOptions);
  res.json({ message: "Logged out" });
});

export const me = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  if (!req.auth) {
    throw new ApiError(401, "Not authenticated");
  }
  const user = await authService.getCurrentUser(req.auth.userId);
  res.json({ user });
});

export const changePassword = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  if (!req.auth) {
    throw new ApiError(401, "Not authenticated");
  }
  const body = changePasswordSchema.parse(req.body);
  await authService.changeOwnPassword(req.auth.userId, body.currentPassword, body.newPassword);

  // The refresh cookie was issued before the change and will now be refused, so clear it
  // rather than leave the browser holding a token that only produces a confusing 401.
  res.clearCookie(REFRESH_COOKIE, clearCookieOptions);
  res.json({ message: "Password changed. Please sign in again." });
});
