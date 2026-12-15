#!/bin/sh
# Read-only health/order checks every 30 minutes. Writes (supplier orders, price changes) are never
# scheduled: they go through the Approval Queue in the web app.
W=http://worker:8787
while true; do
  now=$(date -u +%Y-%m-%dT%H:%M)
  from=$(date -u -d @$(( $(date +%s) - 3*86400 )) +%Y-%m-%d 2>/dev/null || date -u +%Y-%m-%d)
  to=$(date -u +%Y-%m-%d)
  code=$(curl -s -o /tmp/orders.json -w '%{http_code}' -X POST "$W/coupang" \
    -H "Content-Type: application/json" -H "X-Team-Token: $TEAM_TOKEN" \
    -d "{\"method\":\"GET\",\"path\":\"/v2/providers/openapi/apis/api/v4/vendors/{vendorId}/ordersheets\",\"query\":{\"createdAtFrom\":\"$from\",\"createdAtTo\":\"$to\",\"status\":\"ACCEPT\"}}")
  n=$(grep -o '"orderId"' /tmp/orders.json 2>/dev/null | wc -l)
  echo "$now order check: HTTP $code, new (ACCEPT) orders: $n"
  sleep 1800
done
