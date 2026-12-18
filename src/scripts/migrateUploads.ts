/**
 * Copies everything under ./uploads into the configured bucket, keeping the same keys.
 *
 * Run once when switching a machine from disk storage to S3. The stored paths in the
 * database are unchanged by the move — "/uploads/media/x.jpg" resolves to the object
 * "media/x.jpg" — so nothing else needs updating and the app keeps working either way.
 *
 *   npm run storage:migrate           # copy anything missing
 *   npm run storage:migrate -- --force  # re-upload even if already present
 *
 * Local files are left in place. Delete them yourself once you are satisfied, so a mistake
 * here is recoverable.
 */
import fs from "fs";
import path from "path";
import { BUCKETS, UPLOAD_ROOT } from "../middleware/upload";
import { objectExists, putObject, storageEnabled, storageLabel } from "../utils/objectStore";

/**
 * Enough of a mime table for what this app accepts. A dependency would be overkill for a
 * script that runs once, and the content type matters: S3 serves whatever it is told, so
 * getting it wrong makes the browser download a brochure instead of displaying it.
 */
const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".jfif": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function contentType(name: string): string {
  return MIME[path.extname(name).toLowerCase()] || "application/octet-stream";
}

const force = process.argv.includes("--force");

/** Every file under a bucket directory, including the per-organization sub-folders. */
function walk(dir: string, base = ""): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return walk(path.join(dir, entry.name), rel);
    return [rel];
  });
}

async function main() {
  if (!storageEnabled()) {
    console.error(
      "No bucket configured. Set S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY first."
    );
    process.exit(1);
  }

  console.log(`Copying ${UPLOAD_ROOT} -> ${storageLabel()}${force ? " (forced)" : ""}\n`);

  let uploaded = 0;
  let skipped = 0;
  let failed = 0;
  let bytes = 0;

  for (const bucket of BUCKETS) {
    const dir = path.join(UPLOAD_ROOT, bucket);
    const names = walk(dir);
    if (names.length === 0) continue;
    console.log(`${bucket}: ${names.length} file(s)`);

    for (const name of names) {
      const key = `${bucket}/${name}`;
      try {
        if (!force && (await objectExists(key))) {
          skipped += 1;
          continue;
        }
        const body = await fs.promises.readFile(path.join(dir, name));
        await putObject(key, body, contentType(name));
        uploaded += 1;
        bytes += body.length;
        console.log(`  uploaded ${key} (${(body.length / 1024).toFixed(0)} KB)`);
      } catch (err) {
        failed += 1;
        console.error(`  FAILED   ${key}: ${(err as Error).message}`);
      }
    }
  }

  console.log(
    `\n${uploaded} uploaded (${(bytes / 1024 / 1024).toFixed(1)} MB), ${skipped} already there, ${failed} failed`
  );
  if (uploaded > 0) {
    console.log("Local copies left in place — delete ./uploads yourself once you have checked the app.");
  }
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
