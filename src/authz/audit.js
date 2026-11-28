import { prisma } from "../prisma.js";
import { logger } from "../logger.js";

function plain(value) {
  if (value === undefined || value === null) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

/**
 * Write an append-only audit event. Pass the transaction client when the
 * audited change must commit atomically with the event.
 */
export async function recordAudit(
  db,
  req,
  { action, entityType, entityId = null, before = null, after = null },
) {
  const client = db ?? prisma;
  const principal = req?.principal;
  return client.auditEvent.create({
    data: {
      actorUser: principal?.userId
        ? { connect: { id: principal.userId } }
        : undefined,
      action,
      entityType,
      entityId: entityId === undefined || entityId === null ? null : String(entityId),
      before: plain(before),
      after: plain(after),
      ip: req?.ip ?? null,
      userAgent: req?.headers?.["user-agent"] ?? null,
      requestId: req?.requestId ?? null,
    },
  });
}

export async function safeAudit(db, req, event) {
  try {
    return await recordAudit(db, req, event);
  } catch (err) {
    logger.error(
      { err, reqId: req?.requestId, action: event?.action },
      "failed to record audit event",
    );
    return null;
  }
}
