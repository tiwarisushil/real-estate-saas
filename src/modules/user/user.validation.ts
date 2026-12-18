import { Types } from "mongoose";
import { z } from "zod";

export const objectId = z.string().refine((v) => Types.ObjectId.isValid(v), "Invalid id");

/** Same rule everywhere a password is set — see auth.validation for why 72 is the ceiling. */
const passwordRule = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(72, "Password must be 72 characters or fewer");

/** An admin setting somebody else's password on their behalf. */
export const setPasswordSchema = z.object({
  newPassword: passwordRule,
  /**
   * Defaults to true: a password somebody else chose is a temporary one by nature, and the
   * person should replace it with one only they know.
   */
  mustChangePassword: z.boolean().optional(),
});

export const createUserSchema = z.object({
  firstName: z.string().trim().min(2).max(50),
  lastName: z.string().trim().max(50).optional(),
  email: z.string().trim().email(),
  password: passwordRule,
  roleId: objectId,
  phone: z.string().trim().max(20).optional(),
});

export const updateUserSchema = z.object({
  firstName: z.string().trim().min(2).max(50).optional(),
  lastName: z.string().trim().max(50).optional(),
  roleId: objectId.optional(),
  phone: z.string().trim().max(20).optional(),
  status: z.enum(["active", "invited", "disabled"]).optional(),
  /**
   * Only meaningful alongside `status: "disabled"`. Disabling someone who still owns leads
   * is refused unless the request says what happens to them — see `updateUser`.
   */
  transferTo: objectId.nullable().optional(),
  /** The other answer to the same question: park the leads instead of handing them on. */
  unassignLeads: z.boolean().optional(),
  /** Recorded against every lead that moves. */
  transferReason: z.string().trim().max(500).optional(),
});

/** Handing one person's whole book to somebody else. `toUser` null parks it unassigned. */
export const transferLeadsSchema = z.object({
  toUser: objectId.nullable(),
  reason: z.string().trim().min(1, "Give a reason for the transfer").max(500),
});

export const listUsersQuerySchema = z.object({
  search: z.string().optional(),
  role: objectId.optional(),
  status: z.enum(["active", "invited", "disabled"]).optional(),
});
