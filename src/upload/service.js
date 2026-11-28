import crypto from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import { ApiError } from "../errors.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { prisma } from "../prisma.js";
import { optionalUuid, requireEnum } from "./common.js";
import { deleteObject } from "./storage.js";

export const PURPOSES = [
  "POST_COVER",
  "POST_IMAGE",
  "AVATAR",
];

export const MIME_TO_EXT = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

const PURPOSE_SLUG = {
  POST_COVER: "post-cover",
  POST_IMAGE: "post-image",
  AVATAR: "avatar",
};

const ENTITY_TYPES = ["POST", "PROFILE"];

export function normalizeAllowedMime() {
  const raw = Array.isArray(config.allowedMime)
    ? config.allowedMime
    : String(config.allowedMime || "")
        .split(/\s*,\s*/)
        .map((m) => m.trim())
        .filter(Boolean);
  const supported = raw.filter((m) => MIME_TO_EXT[m]);
  return supported.length > 0 ? supported : Object.keys(MIME_TO_EXT);
}

function parseOptionalInt(value, field) {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 10000) {
    throw ApiError.badRequest(`Invalid ${field}`, [
      { field, message: `${field} must be an integer between 1 and 10000` },
    ]);
  }
  return n;
}

export function validateMeta(body = {}) {
  const purpose = requireEnum(body, "purpose", PURPOSES);
  let entityType;
  if (
    body.entityType !== undefined &&
    body.entityType !== null &&
    body.entityType !== ""
  ) {
    if (typeof body.entityType !== "string") {
      throw ApiError.badRequest("Invalid entityType", [
        { field: "entityType", message: "entityType must be a string" },
      ]);
    }
    const normalized = body.entityType.trim().toUpperCase();
    if (!ENTITY_TYPES.includes(normalized)) {
      throw ApiError.badRequest("Invalid entityType", [
        {
          field: "entityType",
          message: `entityType must be one of: ${ENTITY_TYPES.join(", ")}`,
        },
      ]);
    }
    entityType = normalized;
  }
  const entityId = optionalUuid(body.entityId, "entityId");
  const width = parseOptionalInt(body.width, "width");
  const height = parseOptionalInt(body.height, "height");
  return { purpose, entityType, entityId, width, height };
}

/** Validate the upload intent (declared content type + size) at presign time. */
export function validateUploadIntent(body = {}) {
  const allowed = normalizeAllowedMime();
  const contentType = body.contentType;
  if (typeof contentType !== "string" || !allowed.includes(contentType)) {
    throw ApiError.badRequest("Invalid upload", [
      {
        field: "contentType",
        message: `contentType must be one of: ${allowed.join(", ")}`,
      },
    ]);
  }
  const sizeBytes = Number(body.sizeBytes);
  if (!Number.isInteger(sizeBytes) || sizeBytes < 1) {
    throw ApiError.badRequest("Invalid upload", [
      { field: "sizeBytes", message: "sizeBytes must be a positive integer" },
    ]);
  }
  if (sizeBytes > config.imageMaxBytes) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Image exceeds size limit", [
      {
        field: "sizeBytes",
        message: `sizeBytes must be at most ${config.imageMaxBytes} bytes`,
      },
    ]);
  }
  return { contentType, sizeBytes };
}

/**
 * Verify the object R2 actually received before marking the row COMPLETED.
 * The server never sees the bytes during upload, so this is the enforcement
 * point: size, content type, and magic bytes (SVG/spoofed files rejected).
 */
export async function assertUploadedObject({
  head,
  prefix,
  declaredMime,
  declaredSize,
}) {
  if (head.sizeBytes > config.imageMaxBytes) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Image exceeds size limit", [
      {
        field: "file",
        message: `uploaded file must be at most ${config.imageMaxBytes} bytes`,
      },
    ]);
  }
  if (head.sizeBytes !== declaredSize) {
    throw ApiError.badRequest("Invalid upload", [
      {
        field: "file",
        message: `uploaded size (${head.sizeBytes} bytes) does not match the declared size (${declaredSize} bytes)`,
      },
    ]);
  }
  if (head.contentType !== declaredMime) {
    throw ApiError.badRequest("Invalid upload", [
      {
        field: "file",
        message:
          "uploaded content type does not match the declared content type",
      },
    ]);
  }
  let detected;
  try {
    detected = await fileTypeFromBuffer(prefix);
  } catch {
    detected = undefined;
  }
  if (!detected || detected.mime !== declaredMime) {
    throw ApiError.badRequest("Invalid upload", [
      { field: "file", message: "file content does not match content type" },
    ]);
  }
  return head.sizeBytes;
}

export function buildKey(purpose, mime) {
  const ext = MIME_TO_EXT[mime];
  if (!ext) {
    throw ApiError.badRequest("Invalid image", [
      { field: "image", message: `unsupported image type: ${mime}` },
    ]);
  }
  const slug = PURPOSE_SLUG[purpose] || "misc";
  const now = new Date();
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  return `kernel/images/${slug}/${month}/${crypto.randomUUID()}.${ext}`;
}

export function buildCreateData({ userId, key, mime, size, meta }) {
  return {
    uploadedById: userId,
    purpose: meta.purpose,
    entityType: meta.entityType ?? null,
    entityId: meta.entityId ?? null,
    mime,
    sizeBytes: size,
    width: meta.width ?? null,
    height: meta.height ?? null,
    storagePath: key,
    publicUrl: null,
    status: "PENDING",
    // The row (and the presigned PUT URL) expire after this window; objects
    // of unconfirmed uploads are removed by `sweepExpiredUploads`.
    expiresAt: new Date(
      Date.now() + config.upload.pendingTtlMinutes * 60 * 1000,
    ),
    confirmedAt: null,
  };
}

/**
 * Reap PENDING rows whose presigned URL expired and delete their objects.
 * Bounded batch (called opportunistically on presign); failures are logged
 * and retried on the next call. DB rows are marked EXPIRED even when the
 * R2 delete fails, so they are not swept forever.
 */
export async function sweepExpiredUploads(limit = 20) {
  const expired = await prisma.fileUpload.findMany({
    where: { status: "PENDING", expiresAt: { lt: new Date() } },
    select: { id: true, storagePath: true },
    orderBy: { expiresAt: "asc" },
    take: limit,
  });
  if (expired.length === 0) return 0;

  const ids = expired.map((row) => row.id);
  const { count } = await prisma.fileUpload.updateMany({
    where: { id: { in: ids }, status: "PENDING" },
    data: { status: "EXPIRED" },
  });

  const results = await Promise.allSettled(
    expired.map((row) => deleteObject(row.storagePath)),
  );
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      logger.error(
        {
          err: result.reason,
          storagePath: expired[index].storagePath,
        },
        "sweep delete failed",
      );
    }
  });
  return count;
}
