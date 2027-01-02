// Required env (set in the Supabase dashboard, not in the repo):
//   KRAYA_API_KEY
//   KRAYA_LEADS_URL
//   BLOOD_TEST_MESSAGES  who gets the Blood Test WhatsApp sequences: "all", or
//                        comma-separated test numbers (+91...). Unset: nobody.
// Injected by Supabase:
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ALLOWED_ORIGINS = new Set([
  "https://cscsprep.in",
  "https://www.cscsprep.in",
]);

const FORMS = {
  landing: { source: "landing", kraya: { course: true } },
  blood_test: { source: "blood_test", kraya: { course: true } },
  // Sent after the Blood Test, before the report. Kraya's leads API is an
  // upsert keyed on the phone number, so this adds the answers to the lead
  // that the blood_test form created before the test.
  blood_test_profile: { source: "blood_test_profile", kraya: { course: true } },
} as const;

type FormKey = keyof typeof FORMS;
type FormConfig = (typeof FORMS)[FormKey];
type ServiceClient = ReturnType<typeof createClient>;

// The qualifying questions asked after the Blood Test. The landing form asks
// some of them. Same wording and
// options as the courses.cscsprep.in landing-page form. `label` is the
// attribute name the answer gets in Kraya; answers outside `options` are
// dropped.
const PROFILE_FIELDS: Record<
  string,
  { label: string; multi: boolean; options: readonly string[] }
> = {
  role: {
    label: "Role",
    multi: false,
    options: ["S&C Coach", "Physiotherapist", "Student", "Personal Trainer", "Sports Scientist", "Other"],
  },
  education: {
    label: "Education",
    multi: false,
    options: [
      "Sports Science / Exercise Physiology degree",
      "Physiotherapy degree",
      "Physical Education degree",
      "Other bachelor's degree",
      "Currently pursuing a degree",
      "No formal degree yet",
    ],
  },
  certifications: {
    label: "Certifications",
    multi: true,
    options: ["None", "ASCA L1", "ASCA L2", "UKSCA", "ACSM", "ACE", "NASM", "ISSA", "Other"],
  },
  sports: {
    label: "Sports",
    multi: true,
    options: [
      "Football",
      "Cricket",
      "Basketball",
      "Athletics / Track & Field",
      "Combat Sports",
      "Strength Sports (Powerlifting / Weightlifting)",
      "General Fitness / No specific sport",
      "Other",
    ],
  },
  city: {
    label: "City",
    multi: false,
    options: ["Delhi NCR", "Mumbai", "Bangalore", "Chennai", "Hyderabad", "Other"],
  },
  attempted_before: {
    label: "Attempted CSCS before",
    multi: false,
    options: ["Yes", "No"],
  },
  exam_timeline: {
    label: "Exam timeline",
    multi: false,
    options: ["Within 3 months", "3–6 months", "6–12 months", "Haven't decided yet"],
  },
  study_hours: {
    label: "Study hours per week",
    multi: false,
    options: ["Under 3 hrs", "3–6 hrs", "6–10 hrs", "10+ hrs"],
  },
  challenges: {
    label: "Biggest challenges",
    multi: true,
    options: [
      "Don't know where to start",
      "Failing practice questions",
      "Difficulty understanding scientific concepts",
      "Trouble with the Practical section",
      "Lack of motivation & consistency",
      "Not preparing for CSCS",
    ],
  },
  priority: {
    label: "Top priority",
    multi: false,
    options: ["Yes, I'm serious and ready to invest in prep", "Not right now, just exploring"],
  },
};

// Kraya sequences, by name. Starting one replaces the sequence a lead already has,
// so finishing the test cancels the "not finished" reminder.
const SEQUENCES: Record<string, string> = {
  blood_test: "Blood Test not finished (API)",
  blood_test_profile: "Blood Test completed (API)",
};

interface KrayaLeadBody {
  form?: unknown;
  name?: unknown;
  phone?: unknown;
  email?: unknown;
  course?: unknown;
  utm_source?: unknown;
  utm_medium?: unknown;
  utm_campaign?: unknown;
  landing_page?: unknown;
  website?: unknown;
  profile?: unknown;
  score?: unknown;
  tier?: unknown;
}

// Keeps only known questions and allowed answers. Returns the clean answers
// (for Supabase) and the Kraya attributes (label -> comma-joined answers).
function cleanProfile(raw: unknown): {
  answers: Record<string, string[]>;
  attributes: Record<string, string>;
} {
  const answers: Record<string, string[]> = {};
  const attributes: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { answers, attributes };
  }
  for (const [key, field] of Object.entries(PROFILE_FIELDS)) {
    const value = (raw as Record<string, unknown>)[key];
    const list = Array.isArray(value) ? value : [value];
    const picked = [
      ...new Set(
        list.filter((v): v is string =>
          typeof v === "string" && field.options.includes(v)
        ),
      ),
    ];
    const kept = field.multi ? picked : picked.slice(0, 1);
    if (kept.length) {
      answers[key] = kept;
      attributes[field.label] = kept.join(", ");
    }
  }
  return { answers, attributes };
}

function corsHeaders(req: Request): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type",
  };
  const origin = req.headers.get("Origin");
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  return headers;
}

function jsonResponse(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders(req),
    },
  });
}

function optionalText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

// Email is optional on every form. A missing or malformed address is
// dropped, never a reason to reject the lead.
function normalizeEmail(value: unknown): string | null {
  const email = optionalText(value)?.toLowerCase() ?? null;
  if (!email || email.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function normalizePhone(raw: string): string | null {
  const stripped = raw.replace(/[\s()[\]{}–—-]/g, "");
  if (stripped.startsWith("+")) {
    const digits = stripped.slice(1);
    if (/^\d{10,15}$/.test(digits)) return stripped;
    return null;
  }
  if (/^[6-9]\d{9}$/.test(stripped)) return `+91${stripped}`;
  if (/^91\d{10}$/.test(stripped)) return `+${stripped}`;
  if (/^0[6-9]\d{9}$/.test(stripped)) return `+91${stripped.slice(1)}`;
  return null;
}

function redact(value: string, apiKey: string | undefined): string {
  if (!apiKey) return value;
  return value.split(apiKey).join("[redacted]");
}

function leadIdFromResponse(text: string, apiKey: string | undefined): string | null {
  try {
    const parsed = JSON.parse(text) as { lead_id?: unknown };
    const id = parsed?.lead_id;
    if (typeof id === "string" && id.trim()) return redact(id.trim(), apiKey);
    if (typeof id === "number" && Number.isFinite(id)) return redact(String(id), apiKey);
    return null;
  } catch {
    return null;
  }
}

function logKraya(formKey: string, status: number, leadId: string): void {
  console.error("kraya-lead", formKey, status, leadId);
}

async function updateLead(
  supabase: ServiceClient,
  leadId: string,
  patch: Record<string, string | null>,
  formKey: string,
  status: number,
): Promise<void> {
  try {
    const { error } = await supabase.from("leads").update(patch).eq("id", leadId);
    if (error) logKraya(formKey, status, leadId);
  } catch {
    logKraya(formKey, status, leadId);
  }
}

// The sequence to start, or null. Each person gets each message at most once, and
// nothing while they have a call booked. Any doubt or error means no message.
async function sequenceFor(
  supabase: ServiceClient,
  formKey: string,
  leadId: string,
  phone: string,
): Promise<string | null> {
  const sequence = SEQUENCES[formKey];
  const allowed = (Deno.env.get("BLOOD_TEST_MESSAGES") ?? "")
    .split(",").map((v) => v.trim());
  if (!sequence || !(allowed.includes("all") || allowed.includes(phone))) return null;

  // Older rows hold the number in other formats, so match its digits in order.
  const anyFormat = `%${phone.slice(-10).split("").join("%")}`;
  // The page also saves an old-style row during this same visit.
  const beforeThisVisit = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const finished = formKey === "blood_test_profile";
  const [current, older, calls] = await Promise.all([
    supabase.from("leads").select("id").eq("phone", phone).neq("id", leadId)
      .in("source", finished ? ["blood_test_profile"] : ["blood_test", "blood_test_profile"])
      .limit(1),
    supabase.from("leads").select("id").like("phone", anyFormat)
      .lt("created_at", beforeThisVisit)
      .in("source", finished ? ["blood-test"] : ["blood-test", "blood-test-start"])
      .limit(1),
    supabase.from("cal_bookings").select("starts_at").eq("phone", phone)
      .eq("status", "booked").gt("starts_at", new Date().toISOString()).limit(1),
  ]);
  if (current.error || older.error || calls.error) return null;
  return current.data.length || older.data.length || calls.data.length
    ? null
    : sequence;
}

async function syncKraya(
  supabase: ServiceClient,
  formKey: string,
  leadId: string,
  formConfig: FormConfig,
  fields: {
    name: string;
    phone: string;
    email: string;
    course: string;
    landingPage: string;
    utmSource: string;
    utmMedium: string;
    utmCampaign: string;
  },
  attributes: Record<string, string> = {},
  sequence: string | null = null,
): Promise<void> {
  const apiKey = Deno.env.get("KRAYA_API_KEY");
  const url = Deno.env.get("KRAYA_LEADS_URL");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const payload: Record<string, string> = {
      name: fields.name,
      phone: fields.phone,
    };
    if (fields.email) payload.email = fields.email;
    if (formConfig.kraya.course && fields.course) payload.Course = fields.course;
    // Kraya takes any other custom attribute and shows it on the lead.
    if (fields.utmSource) payload["UTM source"] = fields.utmSource;
    if (fields.utmMedium) payload["UTM medium"] = fields.utmMedium;
    if (fields.utmCampaign) payload["UTM campaign"] = fields.utmCampaign;
    for (const [label, value] of Object.entries(attributes)) {
      payload[label] = value;
    }

    if (!url || !apiKey) {
      logKraya(formKey, 0, leadId);
      await updateLead(
        supabase,
        leadId,
        { kraya_error: "0: Kraya is not configured" },
        formKey,
        0,
      );
      return;
    }

    const send = (body: Record<string, string>) =>
      fetch(url, {
        method: "POST",
        headers: {
          "X-KRAYA-API-KEY": apiKey,
          "Content-Type": "application/json",
          "Accept": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

    let res = await send(sequence ? { ...payload, sequence } : payload);
    if (sequence && res.status !== 200) {
      // The lead matters more than the message, so save it without the sequence.
      const why = redact((await res.text()).slice(0, 300), apiKey);
      console.error("kraya-lead", formKey, "sequence", res.status, why);
      res = await send(payload);
    }

    let text = "";
    try {
      text = await res.text();
    } catch {
      logKraya(formKey, 0, leadId);
      await updateLead(
        supabase,
        leadId,
        { kraya_error: "0: network" },
        formKey,
        0,
      );
      return;
    }

    if (res.status === 200) {
      const krayaLeadId = leadIdFromResponse(text, apiKey);
      const patch: Record<string, string | null> = {
        kraya_synced_at: new Date().toISOString(),
      };
      if (krayaLeadId) patch.kraya_lead_id = krayaLeadId;
      await updateLead(supabase, leadId, patch, formKey, 200);
      return;
    }

    const krayaError = `${res.status}: ${redact(text, apiKey).slice(0, 300)}`;
    logKraya(formKey, res.status, leadId);
    await updateLead(
      supabase,
      leadId,
      { kraya_error: krayaError },
      formKey,
      res.status,
    );
  } catch (err) {
    const aborted = err instanceof Error && err.name === "AbortError";
    logKraya(formKey, 0, leadId);
    await updateLead(
      supabase,
      leadId,
      { kraya_error: aborted ? "0: timeout" : "0: network" },
      formKey,
      0,
    );
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders(req) });
  }

  if (req.method !== "POST") {
    return jsonResponse(req, { error: "Method not allowed" }, 405);
  }

  let body: KrayaLeadBody;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(req, { error: "Invalid JSON" }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(req, { error: "Invalid JSON" }, 400);
  }

  if (typeof body.website === "string" && body.website.trim() !== "") {
    return jsonResponse(req, { ok: true });
  }

  const formKey = typeof body.form === "string" ? body.form.trim() : "";
  const formConfig = FORMS[formKey as FormKey];
  if (!formConfig) {
    return jsonResponse(req, { error: "Unknown form" }, 400);
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 2 || name.length > 100) {
    return jsonResponse(req, { error: "Name must be 2-100 characters" }, 400);
  }

  const phoneRaw = typeof body.phone === "string" ? body.phone.trim() : "";
  if (!phoneRaw) {
    return jsonResponse(req, { error: "Phone is required" }, 400);
  }

  const phone = normalizePhone(phoneRaw);
  if (!phone) {
    return jsonResponse(req, { error: "Phone is invalid" }, 400);
  }

  const email = normalizeEmail(body.email);
  const course = typeof body.course === "string" ? body.course.trim() : "";
  const utmSource = optionalText(body.utm_source);
  const utmMedium = optionalText(body.utm_medium);
  const utmCampaign = optionalText(body.utm_campaign);
  const landingPage = optionalText(body.landing_page);

  // Only the post-test form carries a score. The landing form carries answers too.
  const isProfile = formKey === "blood_test_profile";
  const profile = isProfile || formKey === "landing"
    ? cleanProfile(body.profile)
    : { answers: {}, attributes: {} as Record<string, string> };
  const score = isProfile && typeof body.score === "number" &&
      Number.isInteger(body.score) && body.score >= 0 && body.score <= 20
    ? body.score
    : null;
  const tier = isProfile ? optionalText(body.tier)?.slice(0, 40) ?? null : null;
  const krayaAttributes: Record<string, string> = { ...profile.attributes };
  if (isProfile) krayaAttributes["Blood test status"] = "Completed";
  if (score !== null) krayaAttributes["Blood test score"] = `${score}/20`;
  if (tier) krayaAttributes["Blood test tier"] = tier;

  const metadata: Record<string, unknown> = {};
  if (course) metadata.course = course;
  if (Object.keys(profile.answers).length) metadata.profile = profile.answers;
  if (score !== null) metadata.score = score;
  if (tier) metadata.tier = tier;

  let supabase: ServiceClient;
  let leadId: string;
  try {
    supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: lead, error: insertError } = await supabase
      .from("leads")
      .insert({
        name,
        phone,
        email,
        source: formConfig.source,
        utm_source: utmSource,
        utm_medium: utmMedium,
        utm_campaign: utmCampaign,
        landing_page: landingPage,
        ...(Object.keys(metadata).length ? { metadata } : {}),
      })
      .select("id")
      .single();

    if (insertError || !lead?.id) {
      console.error("kraya-lead", formKey, 500);
      return jsonResponse(req, { error: "Failed to save lead" }, 500);
    }

    leadId = String(lead.id);

    // Kraya follows up with people who start the test but never finish it.
    // Someone who finished before and is retaking it stays "Completed".
    if (formKey === "blood_test") {
      const { data: finished, error: finishedError } = await supabase
        .from("leads")
        .select("id")
        .eq("phone", phone)
        .eq("source", FORMS.blood_test_profile.source)
        .limit(1);
      if (!finishedError && !finished?.length) {
        krayaAttributes["Blood test status"] = "Started";
      }
    }
  } catch {
    console.error("kraya-lead", formKey, 500);
    return jsonResponse(req, { error: "Failed to save lead" }, 500);
  }

  const sequence = await sequenceFor(supabase, formKey, leadId, phone).catch(() => null);

  try {
    EdgeRuntime.waitUntil(syncKraya(supabase, formKey, leadId, formConfig, {
      name,
      phone,
      email: email ?? "",
      course,
      landingPage: landingPage ?? "",
      utmSource: utmSource ?? "",
      utmMedium: utmMedium ?? "",
      utmCampaign: utmCampaign ?? "",
    }, krayaAttributes, sequence));
  } catch {
    logKraya(formKey, 0, leadId);
  }

  return jsonResponse(req, { ok: true });
});
