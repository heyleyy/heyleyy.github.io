#!/bin/sh
# Writes .dev.vars from the container environment (filled from ../.env), then starts wrangler dev.
set -e
: "${TEAM_TOKEN:?Set TEAM_TOKEN in .env (copy .env.example to .env first)}"
: > .dev.vars
for name in TEAM_TOKEN TEAM_LOGIN_ID TEAM_LOGIN_PW POSTECH_API_KEYS ANTHROPIC_API_KEY GEMINI_API_KEY \
  COUPANG_ACCESS_KEY COUPANG_SECRET_KEY COUPANG_VENDOR_ID COUPANG_WING_USER_ID \
  NAVER_AD_API_KEY NAVER_AD_SECRET NAVER_AD_CUSTOMER_ID NAVER_CLIENT_ID NAVER_CLIENT_SECRET \
  DOMEGGOOK_API_KEY DOMEGGOOK_ID DOMEGGOOK_PW \
  IG_USER_ID META_ACCESS_TOKEN THREADS_USER_ID THREADS_ACCESS_TOKEN; do
  eval "v=\${$name:-}"
  if [ -n "$v" ]; then
    esc=$(printf '%s' "$v" | sed 's/\\/\\\\/g; s/"/\\"/g')
    printf '%s="%s"\n' "$name" "$esc" >> .dev.vars
  fi
done
printf 'LOCAL_CONFIG="1"\nPUBLIC_WORKER_URL="%s"\n' "${PUBLIC_WORKER_URL:-http://localhost:8787}" >> .dev.vars
exec npx wrangler dev --ip 0.0.0.0 --port 8787 --var "ALLOWED_ORIGINS:${ALLOWED_ORIGINS:-http://localhost:8080}"
