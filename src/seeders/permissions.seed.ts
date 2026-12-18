import { ALL_MODULE_ACTIONS } from "../config/permissionMatrix";
import { Permission } from "../models/Permission";

export async function seedPermissions(): Promise<Map<string, string>> {
  await Permission.bulkWrite(
    ALL_MODULE_ACTIONS.map(({ module, action }) => ({
      updateOne: {
        filter: { module, action },
        update: { $setOnInsert: { module, action } },
        upsert: true,
      },
    }))
  );

  const permissions = await Permission.find().lean();
  const byKey = new Map<string, string>();
  for (const p of permissions) {
    byKey.set(`${p.module}:${p.action}`, p._id.toString());
  }

  console.log(`Permissions seeded: ${byKey.size}`);
  return byKey;
}
