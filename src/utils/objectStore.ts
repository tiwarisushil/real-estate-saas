import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../config/env";

/**
 * Everything that knows the files live in S3.
 *
 * Kept apart from the multer layer above it so the rest of the server deals only in keys —
 * "media/<org>/<uuid>.jpg" — and never in buckets, regions or signatures. Swapping to a
 * different provider later is this file and nothing else.
 *
 * Every function here is a no-op when S3 is unconfigured, which is the local-disk case; the
 * caller checks `storageEnabled()` first rather than each of these throwing.
 */

let client: S3Client | null = null;

function s3(): S3Client {
  if (!client) {
    client = new S3Client({
      region: env.s3.region,
      credentials: {
        accessKeyId: env.s3.accessKeyId,
        secretAccessKey: env.s3.secretAccessKey,
      },
    });
  }
  return client;
}

export function storageEnabled(): boolean {
  return env.s3.enabled;
}

/** Where the files actually are, for the boot log and the integrations screen. */
export function storageLabel(): string {
  return env.s3.enabled ? `S3 ${env.s3.bucket} (${env.s3.region})` : "local disk";
}

export async function putObject(key: string, body: Buffer, contentType?: string): Promise<void> {
  await s3().send(
    new PutObjectCommand({
      Bucket: env.s3.bucket,
      Key: key,
      Body: body,
      ContentType: contentType || "application/octet-stream",
      /*
       * Tells the browser to render rather than download, which is what the PDF viewer and
       * every <img> need. Without it S3 serves a bare octet-stream and the viewer shows a
       * download prompt instead of the brochure.
       */
      ContentDisposition: "inline",
      // A signed link is short-lived but the object behind it never changes — the key
      // carries a UUID, so a new upload is a new key.
      CacheControl: "private, max-age=31536000, immutable",
    })
  );
}

/**
 * A link the browser can fetch directly, valid for a few minutes.
 *
 * Short on purpose. The bucket blocks public access, so this signature is the only way in,
 * and a brochure link pasted into WhatsApp stops working long before it stops being passed
 * around.
 */
export async function signedUrl(key: string, seconds = env.s3.linkMinutes * 60): Promise<string> {
  return getSignedUrl(s3(), new GetObjectCommand({ Bucket: env.s3.bucket, Key: key }), {
    expiresIn: seconds,
  });
}

/** Best effort, like the disk version it replaces: a file that is already gone is fine. */
export async function deleteObject(key: string): Promise<void> {
  await s3()
    .send(new DeleteObjectCommand({ Bucket: env.s3.bucket, Key: key }))
    .catch(() => undefined);
}

export async function objectExists(key: string): Promise<boolean> {
  try {
    await s3().send(new HeadObjectCommand({ Bucket: env.s3.bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
}
