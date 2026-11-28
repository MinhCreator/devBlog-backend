#!/usr/bin/env bash
set -euo pipefail

echo "Node: $(node -v) | npm : $(npm -v)"

npx prisma generate

npx prisma db push --skip-generate

node start