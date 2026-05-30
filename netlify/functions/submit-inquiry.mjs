// ============================================================================
// Netlify Function — server-side proxy to GoHighLevel inbound webhook.
//
// Browsers block direct cross-origin POSTs to services.leadconnectorhq.com
// because GHL does not return a CORS allow-header for preflight requests.
// This function sits on the same origin as the page, so the browser sees
// a same-origin POST. From here the server-side fetch to GHL has no CORS
// restriction.
//
// Required env var (set in Netlify UI or netlify.toml [context.production.env]):
//   GHL_WEBHOOK_URL  — the GHL inbound webhook URL for this portal's pipeline
//
// Optional env var:
//   FALLBACK_EMAIL   — if set, a mailto fallback is logged when GHL is down
// ============================================================================

const GHL_WEBHOOK_URL = process.env.GHL_WEBHOOK_URL;

export default async (request) => {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  // ── Parse ──────────────────────────────────────────────────────────────
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  // ── Validate ───────────────────────────────────────────────────────────
  const first_name   = sanitize(body?.first_name,   80);
  const last_name    = sanitize(body?.last_name,    80);
  const email        = sanitize(body?.email,        254).toLowerCase();
  const phone        = sanitize(body?.phone,        40);
  const organization = sanitize(body?.organization, 200);
  const inquiry_type = sanitize(body?.inquiry_type, 120);
  const message      = sanitize(body?.message,      3000);

  if (!first_name || !last_name || !email) {
    return json({ error: "Missing required fields: first_name, last_name, email" }, 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: "Invalid email address" }, 400);
  }
  if (!inquiry_type) {
    return json({ error: "Missing required field: inquiry_type" }, 400);
  }

  // ── Build payload ──────────────────────────────────────────────────────
  // source, campaign, and submitted_at are set server-side so a
  // client cannot tamper with them.
  const payload = {
    first_name,
    last_name,
    email,
    phone,
    organization,
    inquiry_type,
    message,
    source:       "gary-2-portal",
    campaign:     "Gary 2.0 Web Portal",
    submitted_at: new Date().toISOString(),
  };

  console.log("[Gary 2.0 inquiry proxy] Payload:", JSON.stringify(payload, null, 2));

  // ── Forward to GHL ─────────────────────────────────────────────────────
  if (!GHL_WEBHOOK_URL) {
    // Webhook URL not configured — log the submission and return 200
    // so the user sees a confirmation rather than an error.
    // Remove this branch once GHL_WEBHOOK_URL is set.
    console.warn("[Gary 2.0 inquiry proxy] GHL_WEBHOOK_URL env var is not set. Submission logged only.");
    return json({
      ok: true,
      warning: "GHL_WEBHOOK_URL not configured — submission logged but not forwarded",
      payload_received: payload,
    });
  }

  let upstream;
  let upstreamText = "";
  try {
    upstream = await fetch(GHL_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept:         "application/json",
        "User-Agent":   "gary-2-portal-proxy/1.0",
      },
      body: JSON.stringify(payload),
    });
    upstreamText = await upstream.text();
  } catch (err) {
    console.error("[Gary 2.0 inquiry proxy] Network error reaching GHL:", err);
    return json({ ok: false, error: "Could not reach GHL", details: String(err) }, 502);
  }

  console.log("[Gary 2.0 inquiry proxy] GHL status:", upstream.status);
  console.log("[Gary 2.0 inquiry proxy] GHL response:", upstreamText.slice(0, 500));

  if (!upstream.ok) {
    return json({
      ok: false,
      error:           "GHL rejected the submission",
      upstream_status: upstream.status,
      upstream_body:   upstreamText.slice(0, 2000),
    }, 502);
  }

  return json({
    ok:              true,
    upstream_status: upstream.status,
  });
};

// ── Helpers ────────────────────────────────────────────────────────────────
function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sanitize(input, max = 200) {
  if (typeof input !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, max);
}
