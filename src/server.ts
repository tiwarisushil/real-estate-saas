import "./models";
import { createApp } from "./app";
import { connectDB } from "./config/db";
import { reconcileIndexes } from "./config/indexes";
import { backfillPropertyStatusFlags, backfillLeadSourceFlags } from "./modules/vocabulary/vocabulary.defaults";
import { backfillLeadStatusDefaults } from "./modules/leadStatus/leadStatus.defaults";
import { backfillProjectShape } from "./modules/project/project.migrations";
import { backfillLeadStatusChangedAt } from "./modules/lead/lead.migrations";
import { startMetaSync } from "./modules/integration/meta.sync";
import { env } from "./config/env";
import { storageLabel } from "./utils/objectStore";

async function main() {
  await connectDB();
  await reconcileIndexes();
  await backfillPropertyStatusFlags();
  await backfillLeadSourceFlags();
  await backfillLeadStatusDefaults();
  await backfillLeadStatusChangedAt();
  // Must run before anything reads a project: the old shapes fail the current schema.
  await backfillProjectShape();
  const app = createApp();
  // Pulls new Meta leads on a timer, so capture works before a public webhook URL exists.
  startMetaSync();
  /*
   * A refresh cookie the browser refuses to send back produces no error anywhere — users are
   * simply signed out by every page reload, and nothing in the logs says why. Worth one line
   * at boot, because the two settings that cause it are both environment, not code.
   */
  if (env.cookie.misconfigured) {
    console.warn(
      `WARNING: CLIENT_URL (${env.clientUrl}) and PUBLIC_URL (${env.publicUrl}) are on different ` +
        `domains but not both HTTPS. The refresh cookie has to stay SameSite=Lax, which the ` +
        `browser will not send across domains — users will be signed out on every page refresh. ` +
        `Serve both over HTTPS, or move the API to a subdomain of the app's domain.`
    );
  } else if (env.cookie.sameSite === "none") {
    console.log(
      `Refresh cookie set to SameSite=None; Secure — app and API are on different domains. ` +
        `Safari blocks these by default; a shared domain avoids the problem entirely.`
    );
  }

  /*
   * Worth one line: "files went missing after a deploy" is a bug nobody connects to storage
   * configuration, and this is the only place it is visible before it happens.
   */
  console.log(`File storage: ${storageLabel()}`);
  if (!env.s3.enabled && env.nodeEnv === "production") {
    console.warn(
      "WARNING: uploads are being written to local disk in production. On a container platform " +
        "that disk is rebuilt on every deploy and restart, so uploaded files will disappear " +
        "while the database keeps pointing at them. Set S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID " +
        "and S3_SECRET_ACCESS_KEY."
    );
  }

  app.listen(Number(env.port), () => {
    console.log(`API listening on http://localhost:${env.port}`);
  });
}

main().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
