// Cal ID webhook -> Kraya. When a clarity call is booked or rescheduled, the
// guest is added to Kraya (or updated, matched on phone) in Call Booked.
// No messages are sent from here: no Kraya sequence or booked_at is passed, as
// booked_at would also start Kraya's own call reminders on top of Cal ID's.
//
// Required env (set in the Supabase dashboard, not in the repo):
//   CAL_WEBHOOK_SECRET   same value as "Signing secret" on the Cal ID webhook
//   KRAYA_API_KEY
//   KRAYA_LEADS_URL

const EVENTS = new Set(["BOOKING_CREATED", "BOOKING_RESCHEDULED"]);
const STAGE = "Call Booked";
// Kraya rejects a stage sent without its pipeline.
const PIPELINE = "Leads";

type Json = Record<string, unknown>;

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function asObject(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Json
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

// Same rules as kraya-lead, so both functions match the same Kraya lead.
function normalizePhone(raw: string): string | null {
  const stripped = raw.replace(/[\s()[\]{}–—-]/g, "");
  if (stripped.startsWith("+")) {
    return /^\+\d{10,15}$/.test(stripped) ? stripped : null;
  }
  if (/^[6-9]\d{9}$/.test(stripped)) return `+91${stripped}`;
  if (/^91\d{10}$/.test(stripped)) return `+${stripped}`;
  if (/^0[6-9]\d{9}$/.test(stripped)) return `+91${stripped.slice(1)}`;
  return null;
}

async function validSignature(
  body: string,
  header: string | null,
  secret: string,
): Promise<boolean> {
  if (!header || !/^[0-9a-f]{64}$/i.test(header)) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signature = Uint8Array.from(
    header.match(/../g)!,
    (pair) => parseInt(pair, 16),
  );
  return crypto.subtle.verify(
    "HMAC",
    key,
    signature,
    new TextEncoder().encode(body),
  );
}

export function readGuest(payload: Json): {
  name: string;
  email: string;
  phone: string | null;
} {
  const guest = asObject(Array.isArray(payload.attendees) ? payload.attendees[0] : null);
  const responses = asObject(payload.responses);
  const answer = (key: string) => text(asObject(responses[key]).value);

  // The phone is on the guest, in the standard phone answer, or in a custom
  // question whose name mentions phone.
  const phoneKeys = Object.keys(responses).filter((key) =>
    /phone|mobile|whatsapp/i.test(key) ||
    /phone|mobile|whatsapp/i.test(text(asObject(responses[key]).label))
  );
  const candidates = [text(guest.phoneNumber), ...phoneKeys.map(answer)];
  let phone: string | null = null;
  for (const candidate of candidates) {
    phone = phone ?? normalizePhone(candidate);
  }
  return {
    name: (text(guest.name) || answer("name")).slice(0, 100),
    email: (text(guest.email) || answer("email")).toLowerCase(),
    phone,
  };
}

export async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  const secret = Deno.env.get("CAL_WEBHOOK_SECRET");
  const apiKey = Deno.env.get("KRAYA_API_KEY");
  const url = Deno.env.get("KRAYA_LEADS_URL");
  if (!secret || !apiKey || !url) {
    console.error("cal-booking", "not configured");
    return reply({ error: "Not configured" }, 503);
  }

  const raw = await req.text();
  if (!await validSignature(raw, req.headers.get("x-cal-signature-256"), secret)) {
    return reply({ error: "Invalid signature" }, 401);
  }

  let body: Json;
  try {
    body = asObject(JSON.parse(raw));
  } catch {
    return reply({ error: "Invalid JSON" }, 400);
  }

  const event = text(body.triggerEvent);
  if (!EVENTS.has(event)) return reply({ ok: true, skipped: true });

  const payload = asObject(body.payload);
  const guest = readGuest(payload);
  const booking = text(payload.uid);
  if (!guest.name || !guest.phone) {
    console.error("cal-booking", event, booking, "missing name or phone");
    return reply({ error: "Missing name or phone" }, 422);
  }

  const lead: Record<string, string> = {
    name: guest.name,
    phone: guest.phone,
    pipeline: PIPELINE,
    stage: STAGE,
  };
  if (guest.email) lead.email = guest.email;

  let reason = "unreachable";
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "X-KRAYA-API-KEY": apiKey,
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify(lead),
      signal: AbortSignal.timeout(8000),
    });
    const answer = (await res.text()).split(apiKey).join("[redacted]");
    if (res.status === 200) return reply({ ok: true });
    reason = `${res.status}: ${answer.slice(0, 300)}`;
  } catch {
    // Network error or timeout: keep "unreachable".
  }
  console.error("cal-booking", event, booking, "kraya", reason);
  // Not 200, so Cal ID sees a failed delivery. Only signed callers get here.
  return reply({ error: "Kraya did not accept the lead", reason }, 502);
}

if (import.meta.main) Deno.serve(handle);
