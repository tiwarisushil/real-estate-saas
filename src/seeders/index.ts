import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import "../models";
import { connectDB } from "../config/db";
import { env } from "../config/env";
import { Role } from "../models/Role";
import { User } from "../models/User";
import { seedPermissions } from "./permissions.seed";
import { seedSystemRoles } from "./roles.seed";
import { seedDemoOrganization } from "./demo.seed";

async function seedSuperAdmin(): Promise<void> {
  const superAdminRole = await Role.findOne({ organization: null, slug: "super_admin" });
  if (!superAdminRole) {
    throw new Error("super_admin role missing after role seed");
  }

  const email = env.seedAdmin.email.toLowerCase();
  if (await User.findOne({ email })) {
    console.log(`Super admin already exists: ${email}`);
    return;
  }

  if (!env.seedAdmin.password) {
    throw new Error("SEED_ADMIN_PASSWORD is not set in .env");
  }

  await User.create({
    organization: null,
    email,
    passwordHash: await bcrypt.hash(env.seedAdmin.password, 10),
    firstName: env.seedAdmin.firstName,
    lastName: env.seedAdmin.lastName,
    role: superAdminRole._id,
    isSuperAdmin: true,
    status: "active",
  });
  console.log(`Super admin created: ${email}`);
}

async function seed() {
  await connectDB();
  const permissionIdByKey = await seedPermissions();
  await seedSystemRoles(permissionIdByKey);
  await seedSuperAdmin();

  /*
   * The demo organization ships a known email and the password "Admin@123". That is a
   * convenience on a laptop and an open door on a public server, so it is opt-in — and
   * refused outright in production, where no flag should be able to create it.
   */
  if (env.seedDemo && env.nodeEnv === "production") {
    console.log("SEED_DEMO ignored: refusing to create the demo organization in production");
  } else if (env.seedDemo) {
    await seedDemoOrganization();
  } else {
    console.log("Skipping demo organization (set SEED_DEMO=true to create it)");
  }
  await mongoose.disconnect();
}

seed()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  });
