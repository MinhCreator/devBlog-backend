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

export { intEnv, boolEnv, listEnv };
