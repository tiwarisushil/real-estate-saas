import { Response } from "express";
import { AuthenticatedRequest } from "../../middleware/auth";
import { asyncHandler } from "../../utils/asyncHandler";
import * as notificationService from "./notification.service";
import { listNotificationsQuerySchema, markReadSchema } from "./notification.validation";

export const listNotifications = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listNotificationsQuerySchema.parse(req.query);
  res.json(await notificationService.listNotifications(req.orgId!, req.auth!.userId, query));
});

export const unreadCount = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ unread: await notificationService.unreadCount(req.orgId!, req.auth!.userId) });
});

export const markRead = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = markReadSchema.parse(req.body ?? {});
  res.json(await notificationService.markRead(req.orgId!, req.auth!.userId, body));
});
