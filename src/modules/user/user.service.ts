import bcrypt from "bcryptjs";
import { Types } from "mongoose";
import { Role } from "../../models/Role";
import { User } from "../../models/User";
import { ApiError } from "../../utils/ApiError";
import {
  createUserSchema,
  listUsersQuerySchema,
  setPasswordSchema,
  transferLeadsSchema,
  updateUserSchema,
} from "./user.validation";
import { getWorkload, transferBook } from "../lead/assignment.service";
import { recordActivity } from "../../utils/activityLog";
import { z } from "zod";

function stripPasswordHash(user: { toObject(): Record<string, unknown> }) {
  const obj = user.toObject();
  delete obj.passwordHash;
  return obj;
}

async function countOtherActiveOrgAdmins(orgId: string, excludeUserId: Types.ObjectId) {
  const orgAdminRole = await Role.findOne({ organization: null, slug: "org_admin" });
  if (!orgAdminRole) return 0;
  return User.countDocuments({
    organization: orgId,
    role: orgAdminRole._id,
    status: "active",
    _id: { $ne: excludeUserId },
  });
}

export async function listUsers(orgId: string, query: z.infer<typeof listUsersQuerySchema>) {
  const filter: Record<string, unknown> = { organization: orgId };
  if (query.role) filter.role = query.role;
  if (query.status) filter.status = query.status;
  if (query.search) {
    filter.$or = [
      { firstName: { $regex: query.search, $options: "i" } },
      { lastName: { $regex: query.search, $options: "i" } },
      { email: { $regex: query.search, $options: "i" } },
    ];
  }

  return User.find(filter).select("-passwordHash").populate("role").sort({ createdAt: -1 });
}

export async function getUserById(orgId: string, id: string) {
  const user = await User.findOne({ _id: id, organization: orgId }).select("-passwordHash").populate("role");
  if (!user) {
    throw new ApiError(404, "User not found");
  }
  return user;
}

export async function createUser(orgId: string, createdBy: string, body: z.infer<typeof createUserSchema>) {
  const role = await Role.findOne({ _id: body.roleId, $or: [{ organization: orgId }, { organization: null }] });
  if (!role) {
    throw new ApiError(400, "Selected role does not exist");
  }

  const existing = await User.findOne({ email: body.email.toLowerCase() });
  if (existing) {
    throw new ApiError(409, "An account with this email already exists");
  }

  const passwordHash = await bcrypt.hash(body.password, 10);
  const user = await User.create({
    organization: orgId,
    firstName: body.firstName,
    lastName: body.lastName,
    email: body.email.toLowerCase(),
    passwordHash,
    role: role._id,
    phone: body.phone,
    createdBy,
  });

  await user.populate("role");

  await recordActivity({
    organization: orgId,
    performedBy: createdBy,
    module: "users",
    action: "created",
    entityId: user._id,
    entityType: "User",
    summary: `Added ${user.firstName} ${user.lastName ?? ""}`.trim() + ` as ${role.name}`,
    newData: { email: user.email, role: role.name, status: user.status },
  });

  return stripPasswordHash(user);
}

export async function updateUser(orgId: string, requestingUserId: string, id: string, body: z.infer<typeof updateUserSchema>) {
  const user = await User.findOne({ _id: id, organization: orgId });
  if (!user) {
    throw new ApiError(404, "User not found");
  }

  const isSelf = requestingUserId === user._id.toString();
  // Captured before any mutation, so the audit row can name what actually moved.
  const before = { status: user.status, roleId: user.role.toString() };

  if (body.status && body.status !== "active" && isSelf) {
    throw new ApiError(400, "You cannot change your own account status");
  }

  /*
   * Disabling an account that still owns leads is the quiet way a book of business
   * disappears: the leads stay pointed at somebody who can no longer log in, drop out of
   * every `ownOnly` view, and nobody follows them up. So the request has to say what
   * happens to them — hand them on, or park them — and the 409 carries the counts so the
   * caller can ask the question properly rather than guessing.
   */
  const disabling = body.status === "disabled" && user.status !== "disabled";
  if (disabling) {
    const workload = await getWorkload(orgId, id);
    const decided = body.transferTo !== undefined || body.unassignLeads === true;

    if (workload.leads > 0 && !decided) {
      throw new ApiError(
        409,
        `${user.firstName} still owns ${workload.leads} lead(s) and ${workload.openVisits} open site visit(s). Choose who takes them over before disabling the account.`,
        { workload }
      );
    }

    if (workload.leads > 0) {
      await transferBook(orgId, requestingUserId, id, {
        toUser: body.unassignLeads ? null : (body.transferTo ?? null),
        reason: body.transferReason?.trim() || `${user.firstName}'s account was disabled`,
      });
    }
  }

  if (body.roleId) {
    const role = await Role.findOne({ _id: body.roleId, $or: [{ organization: orgId }, { organization: null }] });
    if (!role) {
      throw new ApiError(400, "Selected role does not exist");
    }
    if (isSelf && role.slug !== "org_admin") {
      const currentRole = await Role.findById(user.role);
      if (currentRole?.slug === "org_admin") {
        const remaining = await countOtherActiveOrgAdmins(orgId, user._id);
        if (remaining === 0) {
          throw new ApiError(400, "Cannot remove the last active organization admin's role");
        }
      }
    }
    user.role = role._id;
  }

  if (body.firstName) user.firstName = body.firstName;
  if (body.lastName !== undefined) user.lastName = body.lastName;
  if (body.phone !== undefined) user.phone = body.phone;
  if (body.status) user.status = body.status;

  await user.save();
  // Captured before populate() replaces `user.role` with a full document — Mongoose gives
  // a populated document's own .toString() an inspect-style dump, not the bare id, so this
  // has to run first or both the diff and the stored newData end up with debug output.
  const newRoleId = user.role.toString();
  await user.populate("role");

  /*
   * A readable line, not a raw diff. "Role changed" tells an admin nothing without the two
   * names either side of it — this fetches the previous role's label just for that sentence.
   */
  const parts: string[] = [];
  if (before.roleId !== newRoleId) {
    const prevRole = await Role.findById(before.roleId).select("name").lean();
    const nextRole = user.role as unknown as { name: string };
    parts.push(`role: ${prevRole?.name ?? "?"} -> ${nextRole.name}`);
  }
  if (before.status !== user.status) {
    parts.push(`status: ${before.status} -> ${user.status}`);
  }
  if (parts.length > 0) {
    await recordActivity({
      organization: orgId,
      performedBy: requestingUserId,
      module: "users",
      action: "updated",
      entityId: user._id,
      entityType: "User",
      summary: `Updated ${user.firstName} (${parts.join(", ")})`,
      oldData: before,
      newData: { status: user.status, roleId: newRoleId },
    });
  }

  return stripPasswordHash(user);
}

export async function deleteUser(orgId: string, requestingUserId: string, id: string) {
  const user = await User.findOne({ _id: id, organization: orgId });
  if (!user) {
    throw new ApiError(404, "User not found");
  }

  if (requestingUserId === user._id.toString()) {
    throw new ApiError(400, "You cannot delete your own account");
  }

  const role = await Role.findById(user.role);
  if (role?.slug === "org_admin") {
    const remaining = await countOtherActiveOrgAdmins(orgId, user._id);
    if (remaining === 0) {
      throw new ApiError(400, "Cannot delete the last active organization admin");
    }
  }

  // Same reasoning as disabling, but worse: the leads would point at a user row that no
  // longer exists, so the owner column renders empty and the work is unrecoverable.
  const workload = await getWorkload(orgId, id);
  if (workload.leads > 0) {
    throw new ApiError(
      409,
      `${user.firstName} still owns ${workload.leads} lead(s). Transfer them to someone else first.`,
      { workload }
    );
  }

  const summary = `Deleted ${user.firstName} ${user.lastName ?? ""}`.trim();
  const deletedEmail = user.email;
  await user.deleteOne();

  await recordActivity({
    organization: orgId,
    performedBy: requestingUserId,
    module: "users",
    action: "deleted",
    entityId: user._id,
    entityType: "User",
    summary,
    oldData: { email: deletedEmail },
  });
}

/** What one person is carrying right now — read before disabling them or transferring. */
export async function userWorkload(orgId: string, id: string) {
  const user = await User.findOne({ _id: id, organization: orgId }).select("_id").lean();
  if (!user) {
    throw new ApiError(404, "User not found");
  }
  return getWorkload(orgId, id);
}

/** Hands this person's entire book of leads to somebody else, or back to the pool. */
export async function transferLeads(
  orgId: string,
  requestingUserId: string,
  id: string,
  body: z.infer<typeof transferLeadsSchema>
) {
  return transferBook(orgId, requestingUserId, id, body);
}

/**
 * An admin sets somebody else's password — the recovery path for a forgotten one, since
 * there is no email-based reset.
 *
 * Deliberately refuses the caller's own account: changing your own goes through
 * /auth/change-password, which asks for the current password first. Allowing it here would
 * mean an unattended logged-in browser could take the account over without knowing it.
 */
export async function setUserPassword(
  orgId: string,
  requestingUserId: string,
  id: string,
  body: z.infer<typeof setPasswordSchema>
) {
  const user = await User.findOne({ _id: id, organization: orgId });
  if (!user) {
    throw new ApiError(404, "User not found");
  }

  if (requestingUserId === user._id.toString()) {
    throw new ApiError(
      400,
      "Use Change password to set your own — it asks for your current one first"
    );
  }

  user.passwordHash = await bcrypt.hash(body.newPassword, 10);
  user.passwordChangedAt = new Date();
  user.mustChangePassword = body.mustChangePassword ?? true;
  // An invited account that has never signed in becomes usable the moment it has a password.
  if (user.status === "invited") user.status = "active";
  await user.save();

  /*
   * The most sensitive thing one person can do to another's account here: whoever sets the
   * password can then sign in as them. There is no email-based reset to leave its own trail,
   * so without this row the act is invisible — the target's `passwordChangedAt` moves and
   * nothing records who moved it.
   */
  await recordActivity({
    organization: orgId,
    performedBy: requestingUserId,
    module: "users",
    action: "password_reset",
    entityId: user._id,
    entityType: "User",
    summary: `Set a new password for ${user.firstName} ${user.lastName ?? ""}`.trim(),
    newData: { mustChangePassword: user.mustChangePassword },
  });

  return {
    message: `Password set for ${user.firstName}. Their existing sessions have been signed out.`,
  };
}
