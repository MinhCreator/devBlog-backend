import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "../config.js";

let client;

function r2Endpoint() {
  if (config.r2.endpoint) return config.r2.endpoint.replace(/\/+$/, "");
  return `https://${config.r2.accountId}.r2.cloudflarestorage.com`;
}

export function getR2Client() {
  if (client) return client;

  const { accessKeyId, secretAccessKey, accountId, endpoint } = config.r2;
  if (!accessKeyId || !secretAccessKey || (!accountId && !endpoint)) {
    throw new Error(
      "Cloudflare R2 is not configured: set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. Copy .env.example to .env and configure them.",
    );
  }

  client = new S3Client({
    region: "auto", // Required by the SDK, not used by R2.
    endpoint: r2Endpoint(),
    credentials: { accessKeyId, secretAccessKey },
    // R2 does not need the SDK's default request checksums; they would add
    // signed x-amz-checksum-* parameters that browser uploads cannot produce.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    // Custom endpoints (local MinIO, tests) are not DNS-resolvable per
    // bucket, so use path-style addressing there only (R2 supports both).
    ...(endpoint ? { forcePathStyle: true } : {}),
  });
  return client;
}

const bucket = () => config.r2.bucket;

/**
 * Presigned PUT URL. `ContentType` is part of the signature, so R2 rejects
 * any upload that does not send that exact `Content-Type` header.
 * Note: R2 does not enforce `Content-Length` on presigned PUTs — size is
 * verified server-side at confirm time (see `assertUploadedObject`).
 */
export function signPutUrl(key, { contentType } = {}) {
  const command = new PutObjectCommand({
    Bucket: bucket(),
    Key: key,
    ContentType: contentType,
  });
  return getSignedUrl(getR2Client(), command, {
    expiresIn: config.upload.putUrlTtlSeconds,
  });
}

/** Short-lived presigned GET URL, used by `/uploads/images/:id/content`. */
export function signGetUrl(key) {
  const command = new GetObjectCommand({ Bucket: bucket(), Key: key });
  return getSignedUrl(getR2Client(), command, {
    expiresIn: config.upload.getUrlTtlSeconds,
  });
}

/** Object metadata, or `null` when the key does not exist. */
export async function headObject(key) {
  try {
    const res = await getR2Client().send(
      new HeadObjectCommand({ Bucket: bucket(), Key: key }),
    );
    return {
      sizeBytes: res.ContentLength ?? 0,
      contentType: res.ContentType ?? "",
      etag: res.ETag,
    };
  } catch (err) {
    if (err?.$metadata?.httpStatusCode === 404 || err?.name === "NotFound") {
      return null;
    }
    throw err;
  }
}

/** First bytes of an object (magic-byte sniffing at confirm time). */
export async function getObjectPrefix(key, bytes = 4096) {
  const res = await getR2Client().send(
    new GetObjectCommand({
      Bucket: bucket(),
      Key: key,
      Range: `bytes=0-${bytes - 1}`,
    }),
  );
  const data = await res.Body.transformToByteArray();
  return Buffer.from(data);
}

/** Idempotent delete (S3 delete succeeds for missing keys). */
export async function deleteObject(key) {
  await getR2Client().send(
    new DeleteObjectCommand({ Bucket: bucket(), Key: key }),
  );
}
