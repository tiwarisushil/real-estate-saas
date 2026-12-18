import { Project } from "../../models/Project";

/**
 * Brings existing projects onto the current shape.
 *
 * Two changes needed it: `projectType` became the plural `projectTypes`, and `images` went
 * from bare URL strings to `{ url, title, fileName }` so a gallery can be labelled.
 *
 * Run against the raw collection rather than the model, because Mongoose would try to cast
 * the old values to the new schema and throw on exactly the documents this has to fix. Both
 * updates are idempotent — they match only documents still in the old shape, so a restart
 * that has nothing to do costs two indexed no-ops.
 */
export async function backfillProjectShape(): Promise<void> {
  const collection = Project.collection;

  const typed = await collection.updateMany({ projectType: { $type: "string" } }, [
    // Preserve whatever was already in projectTypes on the odd half-migrated document.
    {
      $set: {
        projectTypes: {
          $setUnion: [{ $ifNull: ["$projectTypes", []] }, ["$projectType"]],
        },
      },
    },
    { $unset: "projectType" },
  ]);

  const imaged = await collection.updateMany({ images: { $elemMatch: { $type: "string" } } }, [
    {
      $set: {
        images: {
          $map: {
            input: "$images",
            as: "image",
            // A partially converted array is possible if a previous run was interrupted,
            // so each element is checked rather than the array as a whole.
            in: {
              $cond: [{ $eq: [{ $type: "$$image" }, "string"] }, { url: "$$image" }, "$$image"],
            },
          },
        },
      },
    },
  ]);

  if (typed.modifiedCount > 0) {
    console.log(`Migrated ${typed.modifiedCount} projects from projectType to projectTypes`);
  }
  if (imaged.modifiedCount > 0) {
    console.log(`Migrated gallery images on ${imaged.modifiedCount} projects to titled entries`);
  }
}
