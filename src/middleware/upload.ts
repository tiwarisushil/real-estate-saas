import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import multer, { type Multer, type StorageEngine } from "multer";
import { ApiError } from "../utils/ApiError";
import { deleteObject, putObject, storageEnabled } from "../utils/objectStore";

/**
 * Where uploaded files go, and the only module that knows.
 *
 * Two backends behind one interface: object storage when it is configured, local disk when
 * it is not. The disk path is for a laptop. On a platform like Render it is actively wrong —
 * the filesystem is rebuilt from the git image on every deploy and restart, so the database
 * keeps its `/uploads/...` paths while the bytes behind them quietly disappear.
 *
 * Call sites never learn which is in use: they hand multer a file and read back a path from
 * `publicUrl()`, exactly as before.
 */
export const UPLOAD_ROOT = path.resolve(process.cwd(), "uploads");

/** Sub-directories under /uploads. One per kind of asset so cleanup stays scoped. */
export const BUCKETS = ["logos", "media", "documents"] as const;
export type Bucket = (typeof BUCKETS)[number];

// Only meaningful for the disk backend; harmless and empty when files go to the bucket.
if (!storageEnabled()) {
  BUCKETS.forEach((bucket) => fs.mkdirSync(path.join(UPLOAD_ROOT, bucket), { recursive: true }));
}

/** ObjectId, checked before it is spliced into a storage key. */
const ORG_ID_RE = /^[a-f0-9]{24}$/i;

/**
 * The name a file is stored under, relative to its bucket.
 *
 * Namespaced by organization so one tenant's files sit in a prefix of their own — it makes a
 * bucket browsable by owner, keeps per-tenant lifecycle rules possible, and means a stray key
 * can always be traced back to who uploaded it. Files predating this have no prefix and stay
 * readable exactly as they are.
 */
function orgPrefix(req: Request): string {
  const orgId = (req as Request & { orgId?: string }).orgId;
  return orgId && ORG_ID_RE.test(orgId) ? `${orgId}/` : "";
}

function storageName(req: Request, originalname: string): string {
  const ext = path.extname(originalname).toLowerCase() || ".bin";
  return `${orgPrefix(req)}${crypto.randomUUID()}${ext}`;
}

const IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/svg+xml", "image/avif"]);
const DOCUMENT_MIME = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

/** Buffers one upload, refusing anything that trips multer's size limit mid-stream. */
function collect(file: Express.Multer.File): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    file.stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    // Busboy raises this once the configured byte cap is passed. Rejecting with multer's own
    // code keeps the message the user sees identical to the disk backend's.
    file.stream.on("limit", () => reject(Object.assign(new Error("File too large"), { code: "LIMIT_FILE_SIZE" })));
    file.stream.on("error", reject);
    file.stream.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

/**
 * Uploads straight to the bucket, held in memory in between.
 *
 * Memory rather than a temp file because the caps here are small — 5 MB for an image, 20 MB
 * for a brochure — and a temp file on an ephemeral disk is the problem this replaces, one
 * step removed.
 */
function s3Engine(bucket: Bucket): StorageEngine {
  return {
    _handleFile(req, file, cb) {
      const filename = storageName(req, file.originalname);
      const key = `${bucket}/${filename}`;
      collect(file)
        .then(async (body) => {
          await putObject(key, body, file.mimetype);
          // `filename` is what publicUrl() turns into the stored path, so the shape the rest
          // of the app sees is unchanged.
          cb(null, { filename, size: body.length });
        })
        .catch((err) => cb(err));
    },
    _removeFile(_req, file, cb) {
      // Multer calls this to undo earlier files when a later one in the same request fails.
      deleteObject(`${bucket}/${file.filename}`)
        .then(() => cb(null))
        .catch(() => cb(null));
    },
  };
}

function diskEngine(bucket: Bucket): StorageEngine {
  return multer.diskStorage({
    destination: (req, _file, cb) => {
      // The org prefix is part of the filename multer is about to join on, so its directory
      // has to exist before the write. It depends only on the request, not on the file.
      fs.mkdirSync(path.join(UPLOAD_ROOT, bucket, orgPrefix(req)), { recursive: true });
      cb(null, path.join(UPLOAD_ROOT, bucket));
    },
    filename: (req, file, cb) => cb(null, storageName(req, file.originalname)),
  });
}

function engine(bucket: Bucket): StorageEngine {
  return storageEnabled() ? s3Engine(bucket) : diskEngine(bucket);
}

function build(bucket: Bucket, allowed: Set<string>, maxBytes: number, label: string): Multer {
  return multer({
    storage: engine(bucket),
    limits: { fileSize: maxBytes },
    fileFilter: (_req, file, cb) => {
      if (!allowed.has(file.mimetype)) {
        cb(new ApiError(400, label));
        return;
      }
      cb(null, true);
    },
  });
}

const MAX_IMAGE = 5 * 1024 * 1024; // 5 MB
const MAX_DOCUMENT = 20 * 1024 * 1024; // 20 MB — brochures and floor-plan PDFs get large

export const uploadLogo = build(
  "logos",
  IMAGE_MIME,
  2 * 1024 * 1024,
  "Logo must be a JPEG, PNG, WebP, or SVG image"
).single("logo");

/** Gallery images for a project. Field name `files`, up to 12 per request. */
export const uploadMedia = build(
  "media",
  IMAGE_MIME,
  MAX_IMAGE,
  "Images must be JPEG, PNG, WebP, AVIF, or SVG"
).array("files", 12);

/**
 * Brochures, floor plans, and legal documents. Images are allowed too — floor plans are
 * routinely handed over as JPEGs rather than PDFs.
 */
export const uploadDocuments = build(
  "documents",
  new Set([...DOCUMENT_MIME, ...IMAGE_MIME]),
  MAX_DOCUMENT,
  "Documents must be a PDF, Word/Excel file, or an image"
).array("files", 12);

/**
 * The invoice or receipt backing one expense. Single file, field name `invoice` — an
 * expense is one payment, so a batch upload here would only create ambiguity about which
 * document is the actual invoice.
 */
export const uploadInvoice = build(
  "documents",
  new Set([...DOCUMENT_MIME, ...IMAGE_MIME]),
  MAX_DOCUMENT,
  "An invoice must be a PDF, Word/Excel file, or a photo of the receipt"
).single("invoice");

/**
 * A CSV being imported. Held in memory rather than written to disk: it is parsed once and
 * thrown away, and a spreadsheet of customer phone numbers has no business sitting in the
 * uploads directory afterwards.
 */
export const uploadCsv = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    // Excel labels a saved CSV as vnd.ms-excel, and some browsers send text/plain.
    const allowed = ["text/csv", "application/csv", "text/plain", "application/vnd.ms-excel"];
    if (!allowed.includes(file.mimetype) && !file.originalname.toLowerCase().endsWith(".csv")) {
      cb(new ApiError(400, "Upload a .csv file — save the sheet as CSV first if it is an Excel file"));
      return;
    }
    cb(null, true);
  },
}).single("file");

/** Path the browser uses to fetch an uploaded file, served by express.static in app.ts. */
export function publicUrl(bucket: Bucket, filename: string): string {
  return `/uploads/${bucket}/${filename}`;
}

/**
 * Splits a stored path into its bucket and storage name, or null if it is not one of ours.
 *
 * The single place that parses these, so the serving route and the delete path can never
 * disagree about what a valid path looks like. Two shapes are accepted: the current
 * "<bucket>/<orgId>/<uuid>.ext" and the older "<bucket>/<uuid>.ext" from before uploads were
 * namespaced. Anything else — an absolute URL, a "..", a nested path — is refused outright
 * rather than sanitised, because there is no legitimate way to produce one.
 */
export function parseUploadPath(url?: string | null): { bucket: Bucket; name: string } | null {
  if (!url) return null;
  const match = /^\/uploads\/(logos|media|documents)\/((?:[a-f0-9]{24}\/)?[A-Za-z0-9._-]+)$/i.exec(url);
  if (!match) return null;
  const [, bucket, name] = match;
  // Belt and braces over the regex: no segment may be a traversal.
  if (name.split("/").some((segment) => segment === "." || segment === "..")) return null;
  return { bucket: bucket as Bucket, name };
}

/**
 * Best-effort cleanup of a replaced file. Only touches paths this module produced, so a
 * caller passing an external URL (or a crafted "../" path) can't delete anything.
 *
 * Returns the promise so a caller that needs the file gone before it responds can await it.
 * Most callers are deleting something nothing points at any more and can ignore it.
 */
export function removeUpload(url?: string | null): Promise<void> {
  const parsed = parseUploadPath(url);
  if (!parsed) return Promise.resolve();
  const { bucket, name } = parsed;
  if (storageEnabled()) {
    return deleteObject(`${bucket}/${name}`);
  }
  return fs.promises.unlink(path.join(UPLOAD_ROOT, bucket, name)).catch(() => undefined);
}


/** Human-readable reason for a multer rejection, so callers surface a clean 400. */
export function uploadErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  const code = (err as { code?: string }).code;
  if (code === "LIMIT_FILE_SIZE") return "That file is too large";
  if (code === "LIMIT_FILE_COUNT") return "Too many files in one upload";
  if (code === "LIMIT_UNEXPECTED_FILE") return "Unexpected file field";
  return "Could not process the uploaded file";
}

/**
 * Wraps a multer middleware so a rejected file surfaces as a clean 400 through the normal
 * error handler instead of multer's own error shape.
 */
export function runUpload(handler: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, (err: unknown) => {
      if (err) {
        next(new ApiError(400, uploadErrorMessage(err)));
        return;
      }
      next();
    });
  };
}

/** The single file multer parsed onto the request, for `.single()` handlers. */
export function uploadedFile(req: Request): Express.Multer.File | undefined {
  return (req as Request & { file?: Express.Multer.File }).file;
}

/** Files multer parsed onto the request, typed so call sites do not re-cast. */
export function uploadedFiles(req: Request): Express.Multer.File[] {
  const files = (req as Request & { files?: Express.Multer.File[] }).files;
  return Array.isArray(files) ? files : [];
}
