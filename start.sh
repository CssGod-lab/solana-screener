#!/bin/bash
cd "$(dirname "$0")"

# Check if pm2 is available
if command -v pm2 &> /dev/null; then
  pm2 delete solana-screener 2>/dev/null
  pm2 start server.mjs --name solana-screener --interpreter node
  pm2 save
  echo "Started solana-screener with PM2 on port 18810"
  pm2 logs solana-screener --lines 5 --nostream
else
  echo "PM2 not found, starting directly..."
  node server.mjs
fi
