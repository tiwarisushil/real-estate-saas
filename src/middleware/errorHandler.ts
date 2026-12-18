import { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import { ZodError } from "zod";
import { ApiError } from "../utils/ApiError";

export function notFoundHandler(_req: Request, res: Response) {
  res.status(404).json({ message: "Not found" });
}

/**
 * Shapes a mongoose error the way a zod one is shaped, so the client's existing field-error
 * rendering picks it up without knowing where the error came from.
 */
function fieldErrors(entries: Array<[string, string]>) {
  const grouped: Record<string, string[]> = {};
  for (const [path, message] of entries) {
    (grouped[path] ??= []).push(message);
  }
  return { formErrors: [], fieldErrors: grouped };
}

/** The field named by a duplicate-key error, e.g. `E11000 ... index: organization_1_slug_1`. */
function duplicateKeyFields(err: mongoose.mongo.MongoServerError): string[] {
  const keys = Object.keys(err.keyPattern ?? err.keyValue ?? {});
  return keys.filter((k) => k !== "organization");
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    res.status(400).json({ message: "Validation error", errors: err.flatten() });
    return;
  }

  if (err instanceof ApiError) {
    res.status(err.status).json({ message: err.message, ...(err.details ? { details: err.details } : {}) });
    return;
  }

  /*
   * Everything below is a database-level rejection of something the user typed. Left to fall
   * through, each one reached the client as a bare 500 "Internal server error" — the request
   * had in fact been understood and refused for a nameable reason, and neither the user nor
   * the log could tell which field was at fault. A save that cannot succeed should say why.
   */
  if (err instanceof mongoose.Error.ValidationError) {
    res.status(400).json({
      message: "Validation error",
      errors: fieldErrors(Object.entries(err.errors).map(([path, e]) => [path, e.message])),
    });
    return;
  }

  if (err instanceof mongoose.Error.CastError) {
    res.status(400).json({
      message: `"${String(err.value)}" is not a valid ${err.kind === "ObjectId" ? "id" : err.kind}`,
      errors: fieldErrors([[err.path, `Not a valid ${err.kind === "ObjectId" ? "id" : err.kind}`]]),
    });
    return;
  }

  if (typeof err === "object" && err !== null && (err as { code?: number }).code === 11000) {
    const dup = err as mongoose.mongo.MongoServerError;
    const fields = duplicateKeyFields(dup);
    res.status(409).json({
      message: fields.length
        ? `Another record already uses this ${fields.join(" and ")}`
        : "Another record with these details already exists",
      ...(fields.length ? { errors: fieldErrors(fields.map((f) => [f, "Already in use"])) } : {}),
    });
    return;
  }

  console.error(err);
  res.status(500).json({ message: "Internal server error" });
}
