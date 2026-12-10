#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${FUNCTION_URL:-}" || -z "${TEST_PHONE:-}" ]]; then
  echo "Set FUNCTION_URL and TEST_PHONE" >&2
  exit 1
fi

payload() {
  python3 -c '
import json, os, sys
phone = os.environ["TEST_PHONE"]
kind = sys.argv[1]
if kind == "valid":
    body = {
        "form": "landing",
        "name": "Test Lead",
        "phone": phone,
        "course": "CSCS",
        "utm_source": "ig",
        "utm_medium": "cpc",
        "utm_campaign": "dec",
        "landing_page": "/landing",
        "website": "",
    }
elif kind == "repeat":
    body = {
        "form": "landing",
        "name": "Test Lead",
        "phone": phone,
        "course": "Nutrition",
        "utm_source": "ig",
        "utm_medium": "cpc",
        "utm_campaign": "dec",
        "landing_page": "/landing",
        "website": "",
    }
elif kind == "invalid-phone":
    body = {
        "form": "landing",
        "name": "Test Lead",
        "phone": "12345",
        "course": "CSCS",
        "website": "",
    }
elif kind == "missing-name":
    body = {
        "form": "landing",
        "phone": phone,
        "course": "CSCS",
        "website": "",
    }
elif kind == "honeypot":
    body = {
        "form": "not-a-form",
        "name": "",
        "phone": "12345",
        "website": "https://spam.example",
    }
elif kind == "unknown-form":
    body = {
        "form": "not-a-form",
        "name": "Test Lead",
        "phone": phone,
        "course": "CSCS",
        "website": "",
    }
elif kind == "leading-zero":
    digits = "".join(ch for ch in phone if ch.isdigit())
    body = {
        "form": "landing",
        "name": "Test Lead",
        "phone": "0" + digits[-10:],
        "course": "CSCS",
        "utm_source": "ig",
        "utm_medium": "cpc",
        "utm_campaign": "dec",
        "landing_page": "/landing",
        "website": "",
    }
else:
    raise SystemExit(f"unknown case {kind}")
print(json.dumps(body))
' "$1"
}

pass=0
fail=0

check() {
  local name="$1"
  local expected="$2"
  local kind="$3"
  local body tmp status response
  body=$(payload "$kind")
  tmp=$(mktemp)
  status=$(curl -sS -o "$tmp" -w "%{http_code}" \
    -X POST "$FUNCTION_URL" \
    -H "Content-Type: application/json" \
    -d "$body")
  response=$(cat "$tmp")
  rm -f "$tmp"

  local ok=0
  if [[ "$status" == "$expected" ]]; then
    if [[ "$expected" == "200" ]]; then
      if [[ "$response" == *'"ok":true'* ]]; then
        ok=1
      fi
    else
      ok=1
    fi
  fi

  if [[ "$ok" -eq 1 ]]; then
    echo "PASS $name ($status)"
    pass=$((pass + 1))
  else
    echo "FAIL $name expected $expected got $status"
    printf '%s\n' "$response"
    fail=$((fail + 1))
  fi
}

check "valid lead" 200 valid
check "leading zero" 200 leading-zero
check "same phone different course" 200 repeat
check "invalid phone" 400 invalid-phone
check "missing name" 400 missing-name
check "honeypot filled" 200 honeypot
check "unknown form" 400 unknown-form

echo "$pass passed, $fail failed"
if [[ "$fail" -ne 0 ]]; then
  exit 1
fi
