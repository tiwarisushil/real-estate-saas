import dotenv from "dotenv";

dotenv.config();

/**
 * Trims a trailing slash off a base URL.
 *
 * Worth doing at the edge rather than at each use. A pasted "https://app.example.com/" makes
 * CORS fail in a way that reads as a dead server — the browser compares origins character for
 * character, so the echoed value simply never matches — and it also turns every built path into
 * a double slash.
 */
function baseUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

/**
 * The registrable domain of a URL — "innovbitai.com" for both "app.innovbitai.com" and
 * "api.innovbitai.com". Deliberately a last-two-labels approximation rather than a full
 * public-suffix list; COOKIE_SAMESITE overrides it for the domains it gets wrong.
 */
function registrableDomain(url: string): string {
  try {
    const labels = new URL(url).hostname.split(".");
    return labels.length <= 2 ? labels.join(".") : labels.slice(-2).join(".");
  } catch {
    return "";
  }
}

/**
 * How the refresh-token cookie is scoped.
 *
 * `SameSite=Lax` is the right default and the safer one, but the browser only sends a Lax
 * cookie on same-site requests — and every call this app makes is XHR, which Lax never counts
 * as same-site once the app and the API sit on different domains. The symptom is losing the
 * session on a page refresh: signing in works, because the access token comes back in the
 * response body, but the cookie is never sent again so nothing can restore it afterwards.
 *
 * So the value follows the deployment. App and API under one domain (app.example.com +
 * api.example.com) keep Lax. Split across domains — a browser app on your own domain talking
 * to an API on onrender.com — needs `SameSite=None`, which browsers only honour on a Secure
 * cookie, hence the HTTPS requirement on both sides.
 *
 * A cross-domain cookie is a third-party cookie, which Safari blocks outright and Chrome is
 * phasing out. `None` is the stopgap; putting the API on a subdomain of the app's own domain
 * is the fix that keeps working.
 */
function cookieScope(clientUrl: string, publicUrl: string, nodeEnv: string) {
  const override = process.env.COOKIE_SAMESITE?.toLowerCase();
  const crossSite = registrableDomain(clientUrl) !== registrableDomain(publicUrl);
  const bothSecure = clientUrl.startsWith("https://") && publicUrl.startsWith("https://");

  const sameSite: "lax" | "none" | "strict" =
    override === "none" || override === "lax" || override === "strict"
      ? override
      : crossSite && bothSecure
        ? "none"
        : "lax";

  return {
    sameSite,
    // SameSite=None is rejected by every browser unless the cookie is also Secure.
    secure: sameSite === "none" || nodeEnv === "production",
    /** True when the split is real but HTTP prevents the only setting that would work. */
    misconfigured: crossSite && !bothSecure && !override,
    crossSite,
  };
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

export const env = {
  port: process.env.PORT || "5000",
  nodeEnv: process.env.NODE_ENV || "development",
  mongoUri: required("MONGO_URI"),
  jwtAccessSecret: required("JWT_ACCESS_SECRET"),
  jwtRefreshSecret: required("JWT_REFRESH_SECRET"),
  jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || "15m",
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "7d",
  clientUrl: baseUrl(process.env.CLIENT_URL || "http://localhost:5173"),
  /** Public base URL webhooks are reachable at — shown in the UI for platform setup. */
  publicUrl: baseUrl(process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || "5000"}`),
  /** Refresh-cookie scoping, derived from where the app and this API actually live. */
  cookie: cookieScope(
    baseUrl(process.env.CLIENT_URL || "http://localhost:5173"),
    baseUrl(process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || "5000"}`),
    process.env.NODE_ENV || "development"
  ),
  /**
   * Object storage for uploaded files.
   *
   * Without these the server writes to local disk, which is right on a laptop and wrong on a
   * platform like Render: the filesystem there is rebuilt from the git image on every deploy
   * and every restart, so anything a user uploaded is simply gone the next morning with the
   * database still pointing at it.
   */
  s3: {
    bucket: process.env.S3_BUCKET || "",
    region: process.env.S3_REGION || "",
    accessKeyId: process.env.S3_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || "",
    /** Minutes a generated file link stays valid. Short: links get forwarded. */
    linkMinutes: Number(process.env.S3_LINK_MINUTES ?? 15),
    get enabled(): boolean {
      // All four or none — a half-configured bucket silently falling back to disk is the
      // exact failure this whole change exists to remove.
      return Boolean(this.bucket && this.region && this.accessKeyId && this.secretAccessKey);
    },
  },
  /** 32-byte hex key encrypting third-party integration credentials at rest. */
  integrationEncryptionKey: process.env.INTEGRATION_ENCRYPTION_KEY || "",
  /**
   * Meta app credentials are per organization, not platform-wide — each builder registers their
   * own Facebook app and owns their own data relationship with Meta. The only thing set here is
   * the Graph version, pinned so a Meta release can't change response shapes under us.
   */
  meta: {
    // v21.0 expires 21 Jan 2027; v25.0 runs to 29 Jul 2028. Meta retires versions on a fixed
    // schedule and calls to an expired one simply stop working, so this is worth keeping current.
    apiVersion: process.env.META_API_VERSION || "v25.0",
    /**
     * How often to poll Meta for new leads. This is what makes capture automatic without a
     * public webhook URL — set to 0 to rely on webhooks alone.
     */
    syncMinutes: Number(process.env.META_SYNC_MINUTES ?? 15),
  },
  /**
   * Whether `npm run seed` also creates the Demo Builders sample organization.
   *
   * Off unless explicitly asked for, because that seeder creates a working login with a
   * published password. Useful on a laptop; a way in on a public server.
   */
  seedDemo: process.env.SEED_DEMO === "true",
  seedAdmin: {
    firstName: process.env.SEED_ADMIN_FIRST_NAME || "Super",
    lastName: process.env.SEED_ADMIN_LAST_NAME || "Admin",
    email: process.env.SEED_ADMIN_EMAIL || "admin@platform.com",
    password: process.env.SEED_ADMIN_PASSWORD || "",
  },
};
