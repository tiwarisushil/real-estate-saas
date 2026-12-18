import { Types } from "mongoose";
import { z } from "zod";

const objectId = z.string().refine((v) => Types.ObjectId.isValid(v), "Invalid id");

const permissionAssignment = z.object({
  permission: objectId,
  conditions: z.record(z.unknown()).nullable().optional(),
});

export const createRoleSchema = z.object({
  name: z.string().trim().min(2).max(50),
  description: z.string().trim().max(200).optional(),
  permissions: z.array(permissionAssignment).default([]),
});

export const updateRoleSchema = z.object({
  name: z.string().trim().min(2).max(50).optional(),
  description: z.string().trim().max(200).optional(),
  isActive: z.boolean().optional(),
});

export const updateRolePermissionsSchema = z.object({
  permissions: z.array(permissionAssignment),
});
