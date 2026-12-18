import bcrypt from "bcryptjs";
import { Organization, OrganizationDocument } from "../../models/Organization";
import { Role, RoleDocument } from "../../models/Role";
import { User, UserDocument } from "../../models/User";
import { ApiError } from "../../utils/ApiError";
import { signAccessToken, signRefreshToken, verifyRefreshToken } from "../../utils/tokens";
import { slugify } from "../../utils/slugify";
import { getRolePermissions } from "../../middleware/permission";
import { recordActivity } from "../../utils/activityLog";
import { z } from "zod";
import { registerSchema } from "./auth.validation";
import { effectiveAccess } from "../../models/Organization";
import { ensureLeadStatuses } from "../leadStatus/leadStatus.defaults";
import { ensureVocabulary } from "../vocabulary/vocabulary.defaults";

export interface AuthUserResponse {
  id: string;
  email: string;
  firstName: string;
  lastName?: string;
  status: string;
  isSuperAdmin: boolean;
  /** True when an admin set this password and the person hasn't replaced it yet. */
  mustChangePassword: boolean;
  organization: {
    id: string;
    name: string;
    slug: string;
    logo?: string;
    brandColor?: string;
    subscriptionPlan?: string;
    /** So the app can put a read-only tenant behind a banner instead of silent 402s. */
    access: string;
    accessReason?: string;
  } | null;
  role: { id: string; name: string; slug: string };
  permissions: Array<{ module: string; action: string }>;
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  user: AuthUserResponse;
}

async function buildAuthResult(user: UserDocument, role: RoleDocument, organization: OrganizationDocument | null): Promise<AuthResult> {
  const accessToken = signAccessToken({
    sub: user._id.toString(),
    orgId: organization ? organization._id.toString() : null,
    roleId: role._id.toString(),
    isSuperAdmin: user.isSuperAdmin ?? false,
  });
  const refreshToken = signRefreshToken({ sub: user._id.toString() });

  const permissions = user.isSuperAdmin ? [] : await getRolePermissions(role._id.toString());

  return {
    accessToken,
    refreshToken,
    user: {
      id: user._id.toString(),
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName ?? undefined,
      status: user.status ?? "active",
      isSuperAdmin: user.isSuperAdmin ?? false,
      mustChangePassword: user.mustChangePassword ?? false,
      organization: organization
        ? {
            id: organization._id.toString(),
            name: organization.name,
            slug: organization.slug,
            logo: organization.logo ?? undefined,
            brandColor: (organization.settings as { brandColor?: string } | undefined)?.brandColor,
            subscriptionPlan: organization.subscriptionPlan ?? undefined,
            access: effectiveAccess(organization).access,
            accessReason: effectiveAccess(organization).reason,
          }
        : null,
      role: { id: role._id.toString(), name: role.name, slug: role.slug },
      permissions: permissions.map((p) => ({ module: p.module, action: p.action })),
    },
  };
}

async function loadUserContext(userId: string, issuedAt?: number): Promise<{ user: UserDocument; role: RoleDocument; organization: OrganizationDocument | null }> {
  const user = await User.findById(userId);
  if (!user || user.status !== "active") {
    throw new ApiError(401, "Account no longer active");
  }

  /*
   * A session started before the password changed is no longer a session that password
   * authorised. Checked on refresh rather than on every request: the access token lives
   * 15 minutes, so this ends the session within that window without putting a database
   * read in front of every single call.
   */
  if (issuedAt && user.passwordChangedAt && user.passwordChangedAt.getTime() > issuedAt * 1000) {
    throw new ApiError(401, "Your password was changed. Please sign in again.");
  }
  const role = await Role.findById(user.role);
  if (!role) {
    throw new ApiError(500, "User has no valid role assigned");
  }
  const organization = user.organization ? await Organization.findById(user.organization) : null;
  return { user, role, organization };
}

export async function login(
  email: string,
  password: string,
  meta: { ip?: string; userAgent?: string } = {}
): Promise<AuthResult> {
  const user = await User.findOne({ email: email.toLowerCase() });
  if (!user) {
    throw new ApiError(401, "Invalid email or password");
  }
  if (user.status !== "active") {
    throw new ApiError(403, "This account is not active. Contact an administrator.");
  }

  const isMatch = await bcrypt.compare(password, user.passwordHash);
  if (!isMatch) {
    throw new ApiError(401, "Invalid email or password");
  }

  const role = await Role.findById(user.role);
  if (!role) {
    throw new ApiError(500, "User has no valid role assigned");
  }
  const organization = user.organization ? await Organization.findById(user.organization) : null;

  /*
   * The platform's block switch used to write a boolean nothing read, so an organization
   * could be switched off and its whole staff carried on logging in. A blocked tenant is
   * refused here; a suspended one still gets in, because read-only access is the point of
   * that state — they can see their pipeline, they just cannot change it.
   */
  if (organization && !user.isSuperAdmin) {
    const state = effectiveAccess(organization);
    if (state.access === "blocked") {
      throw new ApiError(
        403,
        state.reason
          ? `This account has been blocked. ${state.reason}`
          : "This account has been blocked. Please contact support."
      );
    }
  }

  user.lastLoginAt = new Date();
  await user.save();

  await recordActivity({
    organization: organization?._id ?? null,
    performedBy: user._id,
    module: "auth",
    action: "login",
    entityId: user._id,
    entityType: "User",
    summary: `${user.firstName} ${user.lastName ?? ""}`.trim() + " signed in",
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return buildAuthResult(user, role, organization);
}

export async function refreshSession(refreshToken: string): Promise<AuthResult> {
  let payload;
  try {
    payload = verifyRefreshToken(refreshToken);
  } catch {
    throw new ApiError(401, "Invalid or expired refresh token");
  }

  const { user, role, organization } = await loadUserContext(payload.sub, payload.iat);
  if (organization && !user.isSuperAdmin && effectiveAccess(organization).access === "blocked") {
    throw new ApiError(403, "This account has been blocked. Please contact support.");
  }
  return buildAuthResult(user, role, organization);
}

export async function getCurrentUser(userId: string): Promise<AuthUserResponse> {
  const { user, role, organization } = await loadUserContext(userId);
  const result = await buildAuthResult(user, role, organization);
  return result.user;
}

async function generateUniqueOrgSlug(name: string): Promise<string> {
  const base = slugify(name) || "org";
  let slug = base;
  let suffix = 2;
  while (await Organization.exists({ slug })) {
    slug = `${base}-${suffix}`;
    suffix += 1;
  }
  return slug;
}

export async function registerOrganization(input: z.infer<typeof registerSchema>): Promise<AuthResult> {
  const existingUser = await User.findOne({ email: input.admin.email.toLowerCase() });
  if (existingUser) {
    throw new ApiError(409, "An account with this email already exists");
  }

  const orgAdminRole = await Role.findOne({ organization: null, slug: "org_admin" });
  if (!orgAdminRole) {
    throw new ApiError(500, "org_admin system role is not seeded — run the seed script first");
  }

  const slug = await generateUniqueOrgSlug(input.organization.name);
  const organization = await Organization.create({
    name: input.organization.name,
    slug,
    email: input.organization.email,
    phone: input.organization.phone,
  });

  /*
   * Give the new organization its pipeline and pick-lists before anyone can reach the app.
   * Without these a freshly registered company has no lead statuses at all, so the first
   * attempt to create a lead fails with "organization has no lead statuses configured" — a
   * baffling first impression. Super-admin-created organizations already get this treatment;
   * self-registration has to match.
   */
  await ensureLeadStatuses(organization._id.toString());
  await ensureVocabulary(organization._id.toString());

  const passwordHash = await bcrypt.hash(input.admin.password, 10);
  const user = await User.create({
    organization: organization._id,
    email: input.admin.email.toLowerCase(),
    passwordHash,
    firstName: input.admin.firstName,
    lastName: input.admin.lastName || undefined,
    role: orgAdminRole._id,
    status: "active",
  });

  return buildAuthResult(user, orgAdminRole, organization);
}

/**
 * Changing your own password. The current one is required even though the caller is already
 * authenticated — otherwise an unattended logged-in browser is enough to take an account
 * over permanently, which is a bigger hole than the one being closed.
 */
export async function changeOwnPassword(
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const user = await User.findById(userId);
  if (!user) {
    throw new ApiError(404, "User not found");
  }

  const matches = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!matches) {
    throw new ApiError(400, "Your current password is not correct");
  }
  if (await bcrypt.compare(newPassword, user.passwordHash)) {
    throw new ApiError(400, "Choose a password you have not used here before");
  }

  user.passwordHash = await bcrypt.hash(newPassword, 10);
  user.passwordChangedAt = new Date();
  user.mustChangePassword = false;
  await user.save();

  await recordActivity({
    organization: user.organization ?? null,
    performedBy: user._id,
    module: "auth",
    action: "password_changed",
    entityId: user._id,
    entityType: "User",
    summary: "Changed their own password",
  });
}
