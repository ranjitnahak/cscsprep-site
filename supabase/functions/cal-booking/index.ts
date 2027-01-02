// Cal ID webhook -> Kraya. When a clarity call is booked or rescheduled, the
// guest is added to Kraya (or updated, matched on phone) in Call Booked. When a
// call is cancelled and the guest has no other upcoming one, the lead moves to
// Call Back. Cal ID doesn't say who cancelled, so the host cancelling counts too.
// No messages are sent from here: no Kraya sequence or booked_at is passed, as
// booked_at would also start Kraya's own call reminders on top of Cal ID's.
//
// Required env (set in the Supabase dashboard, not in the repo):
//   CAL_WEBHOOK_SECRET   same value as "Signing secret" on the Cal ID webhook
//   KRAYA_API_KEY
//   KRAYA_LEADS_URL
// Injected by Supabase:
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY

const EVENTS = new Set([
  "BOOKING_CREATED",
  "BOOKING_RESCHEDULED",
  "BOOKING_CANCELLED",
]);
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

// cal_bookings, through Supabase's REST API.
async function db(method: string, query: string, body?: Json): Promise<Json[]> {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const res = await fetch(
    `${Deno.env.get("SUPABASE_URL")}/rest/v1/cal_bookings${query}`,
    {
      method,
      headers: {
        "apikey": key,
        "Authorization": `Bearer ${key}`,
        "Content-Type": "application/json",
        "Prefer": "return=representation,resolution=merge-duplicates",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    },
  );
  const answer = await res.text();
  if (!res.ok) throw new Error(`cal_bookings ${res.status}`);
  return answer ? JSON.parse(answer) : [];
}

const filter = (value: string) => encodeURIComponent(value);

function isoTime(value: unknown): string | null {
  const time = new Date(text(value));
  return isNaN(time.getTime()) ? null : time.toISOString();
}

async function sendToKraya(lead: Record<string, string>): Promise<string | null> {
  const apiKey = Deno.env.get("KRAYA_API_KEY")!;
  try {
    const res = await fetch(Deno.env.get("KRAYA_LEADS_URL")!, {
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
    return res.status === 200 ? null : `${res.status}: ${answer.slice(0, 300)}`;
  } catch {
    return "unreachable";
  }
}

export async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  const secret = Deno.env.get("CAL_WEBHOOK_SECRET");
  if (!secret || !Deno.env.get("KRAYA_API_KEY") || !Deno.env.get("KRAYA_LEADS_URL")) {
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
  const uid = text(payload.uid);
  const startsAt = isoTime(payload.startTime);
  if (!guest.name || !guest.phone) {
    console.error("cal-booking", event, uid, "missing name or phone");
    return reply({ error: "Missing name or phone" }, 422);
  }
  const phone = guest.phone;
  const now = new Date().toISOString();

  const lead: Record<string, string> = {
    name: guest.name,
    phone,
    pipeline: PIPELINE,
  };
  if (guest.email) lead.email = guest.email;

  if (event === "BOOKING_CANCELLED") {
    if (!startsAt) return reply({ error: "Missing start time" }, 422);
    let others: Json[];
    try {
      await db("POST", "?on_conflict=phone,starts_at", {
        phone,
        starts_at: startsAt,
        uid: uid || null,
        status: "cancelled",
        updated_at: now,
      });
      others = await db(
        "GET",
        `?select=starts_at&status=eq.booked&phone=eq.${filter(phone)}&starts_at=gt.${filter(now)}`,
      );
    } catch (err) {
      // Without the list, a move could be wrong. Leave the lead where it is.
      console.error("cal-booking", event, uid, err instanceof Error ? err.message : "db");
      return reply({ error: "Could not check other bookings" }, 500);
    }
    if (others.length || startsAt <= now) {
      return reply({ ok: true, moved: false });
    }
    lead.stage = "Call Back";
    lead["Follow-up reason"] = "Cancelled call";
  } else {
    lead.stage = "Call Booked";
    try {
      const oldUid = text(payload.rescheduleUid);
      const oldStart = isoTime(payload.rescheduleStartTime);
      const moved = { status: "moved", updated_at: now };
      if (event === "BOOKING_RESCHEDULED") {
        if (oldUid) await db("PATCH", `?uid=eq.${filter(oldUid)}`, moved);
        if (oldStart) {
          await db("PATCH", `?phone=eq.${filter(phone)}&starts_at=eq.${filter(oldStart)}`, moved);
        }
      }
      if (startsAt) {
        await db("POST", "?on_conflict=phone,starts_at", {
          phone,
          starts_at: startsAt,
          uid: uid || null,
          status: "booked",
          updated_at: now,
        });
      }
    } catch (err) {
      // The lead still has to reach Kraya.
      console.error("cal-booking", event, uid, err instanceof Error ? err.message : "db");
    }
  }

  const problem = await sendToKraya(lead);
  if (!problem) return reply({ ok: true });
  console.error("cal-booking", event, uid, "kraya", problem);
  // Not 200, so Cal ID sees a failed delivery. Only signed callers get here.
  return reply({ error: "Kraya did not accept the lead", reason: problem }, 502);
}

if (import.meta.main) Deno.serve(handle);
