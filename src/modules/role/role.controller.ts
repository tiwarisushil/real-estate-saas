import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as roleService from "./role.service";
import { createRoleSchema, updateRolePermissionsSchema, updateRoleSchema } from "./role.validation";

export const listPermissions = asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
  const permissions = await roleService.listPermissions();
  res.json({ permissions });
});

export const listRoles = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const roles = await roleService.listRoles(req.orgId!);
  res.json({ roles });
});

export const getRoleById = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const role = await roleService.getRoleById(req.orgId!, req.params.id);
  res.json({ role });
});

export const createRole = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createRoleSchema.parse(req.body);
  const role = await roleService.createRole(req.orgId!, req.auth!.userId, body);
  res.status(201).json({ role });
});

export const updateRole = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateRoleSchema.parse(req.body);
  const role = await roleService.updateRole(req.orgId!, req.auth!.userId, req.params.id, body);
  res.json({ role });
});

export const updateRolePermissions = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateRolePermissionsSchema.parse(req.body);
  const role = await roleService.updateRolePermissions(req.orgId!, req.auth!.userId, req.params.id, body);
  res.json({ role });
});

export const deleteRole = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await roleService.deleteRole(req.orgId!, req.auth!.userId, req.params.id);
  res.json({ message: "Role deleted" });
});
