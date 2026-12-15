-- Sync committed migrations with prisma/schema.prisma: fix Role enum,
-- remove legacy WMS tables/columns/enums, add missing blog columns and FKs.

-- AlterEnum: replace legacy Role values with the blog role set.
BEGIN;
CREATE TYPE "Role_new" AS ENUM ('ADMIN', 'MANAGER', 'VIEWER', 'AUTHOR');
ALTER TABLE "public"."invites" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "public"."users" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "users" ALTER COLUMN "role" TYPE "Role_new" USING (
  CASE WHEN "role"::text IN ('OPERATOR', 'OFFICE') THEN 'VIEWER' ELSE "role"::text END::"Role_new"
);
ALTER TABLE "invites" ALTER COLUMN "role" TYPE "Role_new" USING (
  CASE WHEN "role"::text IN ('OPERATOR', 'OFFICE') THEN 'VIEWER' ELSE "role"::text END::"Role_new"
);
ALTER TYPE "Role" RENAME TO "Role_old";
ALTER TYPE "Role_new" RENAME TO "Role";
DROP TYPE "public"."Role_old";
ALTER TABLE "invites" ALTER COLUMN "role" SET DEFAULT 'VIEWER';
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'AUTHOR';
COMMIT;

-- Drop legacy WMS columns from kept tables.
ALTER TABLE "users" DROP COLUMN IF EXISTS "warehouse_id",
DROP COLUMN IF EXISTS "all_warehouses",
DROP COLUMN IF EXISTS "job_role_id";
ALTER TABLE "invites" DROP COLUMN IF EXISTS "warehouse_id";
ALTER TABLE "audit_events" DROP COLUMN IF EXISTS "actor_staff_id";

-- Add missing blog column.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "cover_url" TEXT;

-- Drop legacy WMS tables.
DROP TABLE IF EXISTS
  "adjustment_lines",
  "adjustments",
  "carriers",
  "categories",
  "cycle_count_lines",
  "cycle_counts",
  "customers",
  "document_sequences",
  "inventory_balances",
  "inventory_lots",
  "inventory_reservations",
  "locations",
  "outbox_events",
  "package_lines",
  "packages",
  "pick_tasks",
  "product_suppliers",
  "products",
  "purchase_order_lines",
  "purchase_orders",
  "putaway_tasks",
  "receipt_lines",
  "receipts",
  "roles",
  "sales_order_lines",
  "sales_orders",
  "shipments",
  "staff",
  "staff_sessions",
  "suppliers",
  "transactions",
  "transfer_lines",
  "transfer_orders",
  "warehouses",
  "wave_orders",
  "waves",
  "webhook_deliveries",
  "webhook_endpoints",
  "zones";

-- Drop legacy WMS enums.
DROP TYPE IF EXISTS "AdjustmentStatus";
DROP TYPE IF EXISTS "AdjustmentType";
DROP TYPE IF EXISTS "CycleCountStatus";
DROP TYPE IF EXISTS "PickTaskStatus";
DROP TYPE IF EXISTS "PurchaseOrderStatus";
DROP TYPE IF EXISTS "PutawayStatus";
DROP TYPE IF EXISTS "ReceiptStatus";
DROP TYPE IF EXISTS "ReservationStatus";
DROP TYPE IF EXISTS "SalesOrderStatus";
DROP TYPE IF EXISTS "ShipmentStatus";
DROP TYPE IF EXISTS "TransferStatus";
DROP TYPE IF EXISTS "WaveStatus";
DROP TYPE IF EXISTS "transaction_type_enum";
DROP TYPE IF EXISTS "uom_enum";
DROP TYPE IF EXISTS "zone_type_enum";

-- Add missing foreign keys for invites and access requests.
ALTER TABLE "invites" DROP CONSTRAINT IF EXISTS "invites_invited_by_id_fkey";
ALTER TABLE "invites" ADD CONSTRAINT "invites_invited_by_id_fkey"
  FOREIGN KEY ("invited_by_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "access_requests" DROP CONSTRAINT IF EXISTS "access_requests_reviewed_by_id_fkey";
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_reviewed_by_id_fkey"
  FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
