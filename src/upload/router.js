import { Router } from "express";
import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { readLimiter, writeLimiter } from "../middleware/rate-limiting.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import {
  assertUuid,
  optionalUuid,
  pagedResponse,
  parsePagination,
  toPrismaError,
} from "./common.js";
import {
  PURPOSES,
  assertUploadedObject,
  buildCreateData,
  buildKey,
  sweepExpiredUploads,
  validateMeta,
  validateUploadIntent,
} from "./service.js";
import {
  deleteObject,
  getObjectPrefix,
  headObject,
  signGetUrl,
  signPutUrl,
} from "./storage.js";

export const uploadRouter = Router();
uploadRouter.use(requireAuth);

function uploaderId(req) {
  if (!req.principal?.userId) {
    throw ApiError.forbidden("A user account is required to upload images");
  }
  return req.principal.userId;
}

/**
 * Entity links are soft pointers to a blog post or a profile. They must
 * point at something that exists; otherwise an image could be attached to a
 * nonexistent record by guessing a UUID.
 */
async function assertEntityAccess(req, meta) {
  if (!meta.entityType || !meta.entityId) return;

  if (meta.entityType === "POST") {
    const post = await prisma.post.findUnique({
      where: { id: meta.entityId },
      select: { id: true },
    });
    if (!post) throw ApiError.badRequest("entityId does not reference a post");
    return;
  }

  if (meta.entityType === "PROFILE") {
    const user = await prisma.user.findUnique({
      where: { id: meta.entityId },
      select: { id: true },
    });
    if (!user) throw ApiError.badRequest("entityId does not reference a profile");
    return;
  }

  throw ApiError.badRequest("Invalid entityType", [
    { field: "entityType", message: "entityType must be POST or PROFILE" },
  ]);
}

const STATUSES = ["PENDING", "COMPLETED", "FAILED", "EXPIRED"];

// Creates the PENDING row and a presigned PUT URL. Retries once with a
// fresh key in the (extremely unlikely) event of a storagePath collision.
async function createPendingUpload({ userId, meta, intent }) {
  for (let attempt = 0; ; attempt += 1) {
    const key = buildKey(meta.purpose, intent.contentType);
    const uploadUrl = await signPutUrl(key, {
      contentType: intent.contentType,
    });
    try {
      const row = await prisma.fileUpload.create({
        data: buildCreateData({
          userId,
          key,
          mime: intent.contentType,
          size: intent.sizeBytes,
          meta,
        }),
      });
      return { row, uploadUrl };
    } catch (err) {
      if (err?.code === "P2002" && attempt === 0) continue;
      toPrismaError(err, "FileUpload");
    }
  }
}

uploadRouter.post(
  "/images/presign",
  requirePermission("upload:write"),
  writeLimiter,
  async (req, res) => {
    /* #swagger.tags = ['Blog - Uploads'] */
    const meta = validateMeta(req.body);
    const intent = validateUploadIntent(req.body);
    await assertEntityAccess(req, meta);

    await sweepExpiredUploads().catch((err) => {
      logger.error({ err, reqId: req.requestId }, "upload sweep failed");
    });

    const { row, uploadUrl } = await createPendingUpload({
      userId: uploaderId(req),
      meta,
      intent,
    });

    res.status(201).json({
      id: row.id,
      status: row.status,
      purpose: row.purpose,
      mime: row.mime,
      sizeBytes: row.sizeBytes,
      storagePath: row.storagePath,
      expiresAt: row.expiresAt,
      uploadUrl,
      expiresIn: config.upload.putUrlTtlSeconds,
      // The client must send exactly these headers on the PUT, or R2 will
      // reject the signature.
      headers: { "Content-Type": intent.contentType },
    });
  },
);

uploadRouter.post(
  "/images/:id/confirm",
  requirePermission("upload:write"),
  writeLimiter,
  async (req, res) => {
    /* #swagger.tags = ['Blog - Uploads'] */
    const id = assertUuid(req.params.id);
    const row = await prisma.fileUpload.findUnique({ where: { id } });
    if (!row) throw ApiError.notFound("Image not found");
    if (
      req.principal.role !== "ADMIN" &&
      row.uploadedById !== uploaderId(req)
    ) {
      throw ApiError.forbidden(
        "Only the uploader or an admin can confirm this image",
      );
    }
    if (row.status === "COMPLETED") return res.json(row); // idempotent retry
    if (row.status !== "PENDING") {
      throw ApiError.conflict(
        `Cannot confirm an upload in status ${row.status}`,
      );
    }
    if (row.expiresAt.getTime() <= Date.now()) {
      await prisma.fileUpload
        .update({ where: { id }, data: { status: "EXPIRED" } })
        .catch(() => {});
      await deleteObject(row.storagePath).catch((err) => {
        logger.error(
          { err, reqId: req.requestId, storagePath: row.storagePath },
          "expired-upload delete failed",
        );
      });
      throw new ApiError(
        410,
        "UPLOAD_EXPIRED",
        "Presigned upload has expired; request a new upload URL",
      );
    }

    const head = await headObject(row.storagePath);
    if (!head) {
      throw new ApiError(
        409,
        "UPLOAD_MISSING",
        "File has not been uploaded to storage yet",
      );
    }
    let prefix;
    try {
      prefix = await getObjectPrefix(row.storagePath);
    } catch (err) {
      if (err?.$metadata?.httpStatusCode === 404) {
        throw new ApiError(
          409,
          "UPLOAD_MISSING",
          "File has not been uploaded to storage yet",
        );
      }
      throw err;
    }

    const sizeBytes = await assertUploadedObject({
      head,
      prefix,
      declaredMime: row.mime,
      declaredSize: row.sizeBytes,
    });

    const updated = await prisma.fileUpload.update({
      where: { id },
      data: { status: "COMPLETED", confirmedAt: new Date(), sizeBytes },
    });
    res.json(updated);
  },
);

uploadRouter.get(
  "/images",
  requirePermission("upload:read"),
  readLimiter,
  async (req, res) => {
    /* #swagger.tags = ['Blog - Uploads'] */
    const { page, limit, skip } = parsePagination(req.query);
    const where = {};
    if (req.query.purpose !== undefined && req.query.purpose !== "") {
      if (!PURPOSES.includes(req.query.purpose)) {
        throw ApiError.badRequest("Invalid purpose", [
          {
            field: "purpose",
            message: `purpose must be one of: ${PURPOSES.join(", ")}`,
          },
        ]);
      }
      where.purpose = req.query.purpose;
    }
    if (req.query.status !== undefined && req.query.status !== "") {
      if (!STATUSES.includes(req.query.status)) {
        throw ApiError.badRequest("Invalid status", [
          {
            field: "status",
            message: `status must be one of: ${STATUSES.join(", ")}`,
          },
        ]);
      }
      where.status = req.query.status;
    }
    const entityId = optionalUuid(req.query.entityId, "entityId");
    if (entityId) where.entityId = entityId;
    if (req.query.entityType !== undefined && req.query.entityType !== "") {
      where.entityType = String(req.query.entityType).trim().toUpperCase();
    }
    const q = req.query.q?.trim();
    if (q) {
      where.OR = [
        { storagePath: { contains: q, mode: "insensitive" } },
        { mime: { contains: q, mode: "insensitive" } },
        { uploadedBy: { OR: [
          { name: { contains: q, mode: "insensitive" } },
          { handle: { contains: q, mode: "insensitive" } },
        ] } },
      ];
    }
    const [items, total] = await Promise.all([
      prisma.fileUpload.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
      }),
      prisma.fileUpload.count({ where }),
    ]);
    res.json(pagedResponse(items, total, page, limit));
  },
);

uploadRouter.get(
  "/images/:id/content",
  requirePermission("upload:read"),
  readLimiter,
  async (req, res) => {
    /* #swagger.tags = ['Blog - Uploads'] */
    const id = assertUuid(req.params.id);
    const row = await prisma.fileUpload.findUnique({ where: { id } });
    if (!row) throw ApiError.notFound("Image not found");
    if (row.status === "PENDING") {
      throw new ApiError(
        409,
        "UPLOAD_NOT_READY",
        "Image upload has not been confirmed yet",
      );
    }
    if (row.status !== "COMPLETED") throw ApiError.notFound("Image not found");

    const url = await signGetUrl(row.storagePath);
    res.set("Cache-Control", "no-store");
    res.redirect(302, url);
  },
);

// NOTE: /images/bulk must be registered before /images/:id — Express matches
// in declaration order, so a param route placed first would swallow "bulk".
uploadRouter.delete(
  "/images/bulk",
  requirePermission("upload:write"),
  writeLimiter,
  async (req, res) => {
    /* #swagger.tags = ['Blog - Uploads'] */
    if (req.principal.role !== "ADMIN") {
      throw ApiError.forbidden("Only admins can bulk delete images");
    }
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const validIds = ids.filter((id) => {
      try {
        assertUuid(id, "id");
        return true;
      } catch {
        return false;
      }
    });
    if (validIds.length === 0) {
      throw ApiError.badRequest("ids must contain at least one valid id");
    }
    const rows = await prisma.fileUpload.findMany({
      where: { id: { in: validIds } },
    });
    for (const row of rows) {
      await deleteObject(row.storagePath).catch((err) => {
        logger.error(
          { err, reqId: req.requestId, storagePath: row.storagePath },
          "delete failed",
        );
      });
    }
    const { count } = await prisma.fileUpload.deleteMany({
      where: { id: { in: validIds } },
    });
    res.json({ deleted: count });
  },
);

uploadRouter.delete(
  "/images/:id",
  requirePermission("upload:write"),
  writeLimiter,
  async (req, res) => {
    /* #swagger.tags = ['Blog - Uploads'] */
    const id = assertUuid(req.params.id);
    const row = await prisma.fileUpload.findUnique({ where: { id } });
    if (!row) throw ApiError.notFound("Image not found");
    if (
      req.principal.role !== "ADMIN" &&
      row.uploadedById !== uploaderId(req)
    ) {
      throw ApiError.forbidden(
        "Only the uploader or an admin can delete this image",
      );
    }
    await deleteObject(row.storagePath).catch((err) => {
      logger.error(
        { err, reqId: req.requestId, storagePath: row.storagePath },
        "delete failed",
      );
    });
    try {
      await prisma.fileUpload.update({
        where: { id },
        data: { status: "FAILED" },
      });
    } catch (err) {
      toPrismaError(err, "FileUpload");
    }
    res.status(204).end();
  },
);
