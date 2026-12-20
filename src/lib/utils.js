function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (Number.isNaN(value))
    throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
}

function boolEnv(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  return raw === "true" || raw === "1";
}

function listEnv(name, fallback = [], sep = ",") {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Normalize a stored image reference to an absolute URL. Upload rows hold a
 * relative R2 key ("kernel/images/..."); some clients stored full URLs.
 * Absolute values pass through untouched (no double-prefixing); empty values
 * become null so consumers can fall back to initials/placeholder art.
 */
function imageUrl(value, imageDns = "") {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (!imageDns) return value;
  return `${imageDns.replace(/\/+$/, "")}/${value.replace(/^\/+/, "")}`;
}

export { intEnv, boolEnv, listEnv, imageUrl };
