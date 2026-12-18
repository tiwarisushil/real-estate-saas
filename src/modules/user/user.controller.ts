import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as userService from "./user.service";
import {
  createUserSchema,
  listUsersQuerySchema,
  setPasswordSchema,
  transferLeadsSchema,
  updateUserSchema,
} from "./user.validation";

export const listUsers = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listUsersQuerySchema.parse(req.query);
  const users = await userService.listUsers(req.orgId!, query);
  res.json({ users });
});

export const getUserById = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const user = await userService.getUserById(req.orgId!, req.params.id);
  res.json({ user });
});

export const createUser = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createUserSchema.parse(req.body);
  const user = await userService.createUser(req.orgId!, req.auth!.userId, body);
  res.status(201).json({ user });
});

export const updateUser = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateUserSchema.parse(req.body);
  const user = await userService.updateUser(req.orgId!, req.auth!.userId, req.params.id, body);
  res.json({ user });
});

export const deleteUser = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await userService.deleteUser(req.orgId!, req.auth!.userId, req.params.id);
  res.json({ message: "User deleted" });
});

export const userWorkload = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ workload: await userService.userWorkload(req.orgId!, req.params.id) });
});

export const transferLeads = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = transferLeadsSchema.parse(req.body);
  res.json(await userService.transferLeads(req.orgId!, req.auth!.userId, req.params.id, body));
});

export const setUserPassword = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = setPasswordSchema.parse(req.body);
  res.json(await userService.setUserPassword(req.orgId!, req.auth!.userId, req.params.id, body));
});
