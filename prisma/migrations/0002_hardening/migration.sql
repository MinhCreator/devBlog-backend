-- Shared rate-limit counters so limits hold across API replicas.
CREATE TABLE "rate_limit_counters" (
    "key" TEXT NOT NULL,
    "total_hits" INTEGER NOT NULL,
    "reset_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "rate_limit_counters_pkey" PRIMARY KEY ("key")
);

-- Postgres treats NULLs as distinct in a normal unique index, so the
-- (location_id, product_id, lot_id) constraint does not stop duplicate
-- no-lot rows. Add an explicit partial unique index for that case.
CREATE UNIQUE INDEX "inventory_balances_location_product_null_lot_key"
    ON "inventory_balances" ("location_id", "product_id")
    WHERE "lot_id" IS NULL;
