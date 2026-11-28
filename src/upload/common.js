import { ApiError } from "../errors.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertUuid(value, field = "id") {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw ApiError.badRequest(`Invalid ${field}`, [
      { field, message: `${field} must be a UUID` },
    ]);
  }
  return value;
}

export function optionalUuid(value, field) {
  if (value === undefined || value === null || value === "") return undefined;
  return assertUuid(value, field);
}

export function parsePagination(query = {}, { maxLimit = 100 } = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(
    maxLimit,
    Math.max(1, Number.parseInt(query.limit, 10) || 20),
  );
  return { page, limit, skip: (page - 1) * limit };
}

export function pagedResponse(items, total, page, limit) {
  return {
    data: items,
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  };
}

export function requireString(
  body,
  field,
  { max = 255, optional = false } = {},
) {
  const value = body?.[field];
  if (value === undefined || value === null || value === "") {
    if (optional) return undefined;
    throw ApiError.badRequest(`Invalid ${field}`, [
      { field, message: `${field} is required` },
    ]);
  }
  if (typeof value !== "string") {
    throw ApiError.badRequest(`Invalid ${field}`, [
      { field, message: `${field} must be a string` },
    ]);
  }
  const trimmed = value.trim();
  if (!trimmed && !optional) {
    throw ApiError.badRequest(`Invalid ${field}`, [
      { field, message: `${field} is required` },
    ]);
  }
  if (trimmed.length > max) {
    throw ApiError.badRequest(`Invalid ${field}`, [
      { field, message: `${field} must be at most ${max} characters` },
    ]);
  }
  return trimmed;
}

export function optionalString(body, field, max = 255) {
  const value = body?.[field];
  if (value === undefined || value === null || value === "") return undefined;
  return requireString(body, field, { max });
}

export function requireEnum(body, field, allowed, { optional = false } = {}) {
  const value = body?.[field];
  if (value === undefined || value === null || value === "") {
    if (optional) return undefined;
    throw ApiError.badRequest(`Invalid ${field}`, [
      { field, message: `${field} is required` },
    ]);
  }
  if (!allowed.includes(value)) {
    throw ApiError.badRequest(`Invalid ${field}`, [
      { field, message: `${field} must be one of: ${allowed.join(", ")}` },
    ]);
  }
  return value;
}

export function toPrismaError(err, resource = "Record") {
  if (err?.code === "P2002") {
    const fields = err.meta?.target ?? ["field"];
    throw ApiError.conflict(
      `${resource} with this ${fields.join(", ")} already exists`,
    );
  }
  if (err?.code === "P2025") throw ApiError.notFound(`${resource} not found`);
  if (err?.code === "P2003") {
    throw ApiError.badRequest("Referenced record does not exist", [
      {
        field: err.meta?.field_name || "reference",
        message: "Foreign key violation",
      },
    ]);
  }
  throw err;
}
