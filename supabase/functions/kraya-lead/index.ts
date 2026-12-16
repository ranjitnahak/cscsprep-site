// Required env (set in the Supabase dashboard, not in the repo):
//   KRAYA_API_KEY
//   KRAYA_LEADS_URL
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
} as const;

type FormKey = keyof typeof FORMS;
type FormConfig = (typeof FORMS)[FormKey];
type ServiceClient = ReturnType<typeof createClient>;

interface KrayaLeadBody {
  form?: unknown;
  name?: unknown;
  phone?: unknown;
  course?: unknown;
  utm_source?: unknown;
  utm_medium?: unknown;
  utm_campaign?: unknown;
  landing_page?: unknown;
  website?: unknown;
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

async function syncKraya(
  supabase: ServiceClient,
  formKey: string,
  leadId: string,
  formConfig: FormConfig,
  fields: {
    name: string;
    phone: string;
    course: string;
    landingPage: string;
    utmSource: string;
    utmMedium: string;
    utmCampaign: string;
  },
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
    if (formConfig.kraya.course && fields.course) payload.Course = fields.course;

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

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "X-KRAYA-API-KEY": apiKey,
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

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

  const course = typeof body.course === "string" ? body.course.trim() : "";
  const utmSource = optionalText(body.utm_source);
  const utmMedium = optionalText(body.utm_medium);
  const utmCampaign = optionalText(body.utm_campaign);
  const landingPage = optionalText(body.landing_page);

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
        source: formConfig.source,
        utm_source: utmSource,
        utm_medium: utmMedium,
        utm_campaign: utmCampaign,
        landing_page: landingPage,
        ...(course ? { metadata: { course } } : {}),
      })
      .select("id")
      .single();

    if (insertError || !lead?.id) {
      console.error("kraya-lead", formKey, 500);
      return jsonResponse(req, { error: "Failed to save lead" }, 500);
    }

    leadId = String(lead.id);
  } catch {
    console.error("kraya-lead", formKey, 500);
    return jsonResponse(req, { error: "Failed to save lead" }, 500);
  }

  try {
    EdgeRuntime.waitUntil(syncKraya(supabase, formKey, leadId, formConfig, {
      name,
      phone,
      course,
      landingPage: landingPage ?? "",
      utmSource: utmSource ?? "",
      utmMedium: utmMedium ?? "",
      utmCampaign: utmCampaign ?? "",
    }));
  } catch {
    logKraya(formKey, 0, leadId);
  }

  return jsonResponse(req, { ok: true });
});
