import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import morgan from "morgan";
import { env } from "./config/env";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { UPLOAD_ROOT, parseUploadPath } from "./middleware/upload";
import { signedUrl, storageEnabled } from "./utils/objectStore";
import routes from "./routes";

export function createApp() {
  const app = express();

  app.use(cors({ origin: env.clientUrl, credentials: true }));
  // Keep the raw body around: Meta's X-Hub-Signature-256 is an HMAC of the exact bytes sent,
  // so re-serialising the parsed JSON would produce a different digest.
  app.use(
    express.json({
      limit: "1mb",
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );
  app.use(cookieParser());
  app.use(morgan(env.nodeEnv === "production" ? "combined" : "dev"));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  /*
   * Uploaded files.
   *
   * The path shape is the same whichever backend is in use, so the browser and every stored
   * database row are unaffected by the move to object storage. With a bucket configured this
   * hands out a short-lived signed link and redirects to it: the bytes travel straight from
   * S3 to the browser rather than through this server, and the bucket itself stays closed to
   * the public internet. On a laptop with no bucket it serves the same paths off disk.
   */
  app.use("/uploads", async (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      next();
      return;
    }
    // Mounted rather than a wildcard route: `*path` is Express 5 syntax and this is Express
    // 4, where it silently matches nothing and every file 404s. `req.path` here is the part
    // after the mount, so the full path is rebuilt for the parser.
    const parsed = parseUploadPath(`/uploads${req.path}`);
    if (!parsed) {
      // A path this module could not have produced. Refused rather than looked up, so a
      // crafted "../" can never reach the filesystem or the bucket.
      res.status(404).json({ message: "Not found" });
      return;
    }
    if (!storageEnabled()) {
      next();
      return;
    }
    try {
      const url = await signedUrl(`${parsed.bucket}/${parsed.name}`);
      // 302, not 301: the target carries an expiring signature and must never be cached as
      // this path's permanent home.
      res.redirect(302, url);
    } catch {
      res.status(404).json({ message: "File not found" });
    }
  });

  // Disk fallback, reached only when no bucket is configured.
  app.use("/uploads", express.static(UPLOAD_ROOT, { maxAge: "7d" }));

  app.use("/api/v1", routes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
