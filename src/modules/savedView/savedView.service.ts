import { Types } from "mongoose";
import { z } from "zod";
import { SavedView, SAVED_VIEW_ENTITIES, type SavedViewEntity } from "../../models/SavedView";
import { ApiError } from "../../utils/ApiError";

export const entityQuerySchema = z.object({
  entity: z.enum(SAVED_VIEW_ENTITIES).default("lead"),
});

export const createSavedViewSchema = z.object({
  entity: z.enum(SAVED_VIEW_ENTITIES).default("lead"),
  name: z.string().trim().min(1).max(60),
  /** Opaque to the server — whatever query params the list page uses. */
  filters: z.record(z.string(), z.unknown()).default({}),
  isShared: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

export const updateSavedViewSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  filters: z.record(z.string(), z.unknown()).optional(),
  isShared: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

/** The caller's own views plus anything shared with the org. */
export async function listViews(orgId: string, userId: string, entity: SavedViewEntity) {
  return SavedView.find({
    organization: new Types.ObjectId(orgId),
    entity,
    $or: [{ owner: new Types.ObjectId(userId) }, { isShared: true }],
  })
    .populate("owner", "firstName lastName")
    .sort({ isDefault: -1, name: 1 })
    .lean();
}

/** Only one default per person per list, so promoting one demotes the rest. */
async function clearOtherDefaults(orgId: string, userId: string, entity: SavedViewEntity, exceptId?: Types.ObjectId) {
  await SavedView.updateMany(
    {
      organization: orgId,
      owner: userId,
      entity,
      ...(exceptId ? { _id: { $ne: exceptId } } : {}),
    },
    { $set: { isDefault: false } }
  );
}

export async function createView(orgId: string, userId: string, body: z.infer<typeof createSavedViewSchema>) {
  const view = await SavedView.create({ ...body, organization: orgId, owner: userId });
  if (body.isDefault) await clearOtherDefaults(orgId, userId, body.entity, view._id);
  return view;
}

export async function updateView(
  orgId: string,
  userId: string,
  id: string,
  body: z.infer<typeof updateSavedViewSchema>
) {
  // Ownership, not just org scope: a shared view is readable by everyone but editable
  // only by the person who made it.
  const view = await SavedView.findOne({ _id: id, organization: orgId, owner: userId });
  if (!view) {
    throw new ApiError(404, "View not found, or it belongs to someone else");
  }

  Object.assign(view, body);
  await view.save();
  if (body.isDefault) await clearOtherDefaults(orgId, userId, view.entity as SavedViewEntity, view._id);
  return view;
}

export async function deleteView(orgId: string, userId: string, id: string) {
  const view = await SavedView.findOneAndDelete({ _id: id, organization: orgId, owner: userId });
  if (!view) {
    throw new ApiError(404, "View not found, or it belongs to someone else");
  }
}
