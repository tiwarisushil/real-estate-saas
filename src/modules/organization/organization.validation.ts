import { z } from "zod";
import { ORG_ACCESS, SUBSCRIPTION_PLANS } from "../../models/Organization";

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  phone: z.string().trim().max(20).optional(),
  address: z.string().trim().max(200).optional(),
  city: z.string().trim().max(60).optional(),
  state: z.string().trim().max(60).optional(),
  country: z.string().trim().max(60).optional(),
  logo: z.string().trim().url().optional().or(z.literal("")),
  website: z.string().trim().url().optional().or(z.literal("")),
  gstNumber: z.string().trim().max(30).optional(),
  reraNumber: z.string().trim().max(40).optional(),
  subscriptionPlan: z.enum(SUBSCRIPTION_PLANS).optional(),
  maxUsers: z.number().int().min(1).max(1000).optional(),
  admin: z
    .object({
      firstName: z.string().trim().min(2).max(50),
      lastName: z.string().trim().max(50).optional(),
      email: z.string().trim().email(),
      password: z.string().min(8, "Password must be at least 8 characters"),
    })
    .optional(),
});

export const updateOrganizationSchema = createOrganizationSchema.omit({ admin: true }).partial();

/**
 * Changing what a tenant may do. A reason is required for anything other than restoring
 * them: their staff are shown it when they hit the wall, and "no explanation" is how a
 * support call becomes an argument.
 */
export const updateAccessSchema = z
  .object({
    access: z.enum(ORG_ACCESS),
    reason: z.string().trim().max(500).optional(),
    subscriptionStatus: z.enum(["active", "inactive", "suspended", "expired"]).optional(),
  })
  .refine((body) => body.access === "active" || Boolean(body.reason?.trim()), {
    message: "Give a reason — the organization's staff are shown it",
    path: ["reason"],
  });

export const listOrganizationsQuerySchema = z.object({
  search: z.string().optional(),
  subscriptionPlan: z.enum(["free", "basic", "pro", "enterprise"]).optional(),
  isActive: z.enum(["true", "false"]).optional(),
  access: z.enum(ORG_ACCESS).optional(),
});
