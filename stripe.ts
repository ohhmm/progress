// Donation-to-edit via Stripe Checkout. A non-owner queues an edit (/api/edits),
// starts a Checkout Session (/api/checkout), and the webhook applies the edit
// automatically on successful payment. Inert unless STRIPE_SECRET_KEY and
// STRIPE_WEBHOOK_SECRET are set.

interface StripeEnv {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_ID?: string;
  STRIPE_DONATION_AMOUNT?: string;
  BOARD: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
}

const headers = { "Cache-Control": "no-store" };
const defaultDonationAmount = "500"; // cents

async function verifySignature(secret: string, body: string, signatureHeader: string | null, timestampHeader: string | null) {
  if (!signatureHeader) return false;
  const timestamp = Number(timestampHeader);
  if (!Number.isSafeInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const supplied = signatureHeader.split(",").flatMap(part => {
    const [key, value] = part.trim().split("=");
    return key === "v1" && value ? [value] : [];
  });
  if (supplied.length === 0) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(timestamp + "." + body)));
  return supplied.some(value => {
    const candidate = Uint8Array.from(value.match(/../g)?.map(channel => parseInt(channel, 16)) ?? []);
    if (candidate.length !== signature.length) return false;
    return candidate.reduce((difference, byte, index) => difference | (byte ^ signature[index]), 0) === 0;
  });
}

// Create a Stripe Checkout Session for a queued edit; the webhook applies it on payment.
export async function stripeCheckout(request: Request, env: StripeEnv) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const secret = env.STRIPE_SECRET_KEY;
  if (!secret) return new Response("Stripe is not configured.", { status: 503, headers });
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin) return new Response("Forbidden", { status: 403, headers });
  let body;
  try {
    body = JSON.parse(await request.text()) as { editId?: string };
  } catch {
    return new Response("Invalid JSON", { status: 400, headers });
  }
  if (typeof body.editId !== "string" || !/^[a-f0-9-]{36}$/.test(body.editId)) {
    return new Response("Invalid edit id", { status: 400, headers });
  }
  const lineItem = env.STRIPE_PRICE_ID
    ? { price: env.STRIPE_PRICE_ID, quantity: 1 }
    : {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: Number(env.STRIPE_DONATION_AMOUNT || defaultDonationAmount),
          product_data: { name: "Board edit donation" }
        }
      };
  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("client_reference_id", body.editId);
  form.set("success_url", url.origin + "/board?donated=1");
  form.set("cancel_url", url.origin + "/board");
  form.append("line_items[0][quantity]", String(lineItem.quantity));
  if ("price" in lineItem) form.set("line_items[0][price]", lineItem.price);
  else {
    form.set("line_items[0][price_data][currency]", lineItem.price_data.currency);
    form.set("line_items[0][price_data][unit_amount]", String(lineItem.price_data.unit_amount));
    form.set("line_items[0][price_data][product_data][name]", lineItem.price_data.product_data.name);
  }
  const stripe = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { Authorization: "Bearer " + secret, "Content-Type": "application/x-www-form-urlencoded" },
    body: form
  });
  if (!stripe.ok) return new Response("Stripe session failed", { status: 502, headers });
  const session = await stripe.json() as { url?: string };
  if (!session.url) return new Response("Stripe returned no URL", { status: 502, headers });
  return Response.json({ url: session.url }, { headers });
}

// Apply a queued edit after a successful donation; idempotent via the consumed flag.
export async function stripeWebhook(request: Request, env: StripeEnv) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response("Stripe is not configured.", { status: 503, headers });
  const body = await request.text();
  if (body.length > 1000000) return new Response("Request too large", { status: 413, headers });
  if (!await verifySignature(secret, body, request.headers.get("Stripe-Signature"), request.headers.get("Stripe-Signature-Timestamp"))) {
    return new Response("Invalid signature", { status: 400, headers });
  }
  let event;
  try {
    event = JSON.parse(body) as { type: string; data?: { object?: { client_reference_id?: string; payment_status?: string } } };
  } catch {
    return new Response("Invalid JSON", { status: 400, headers });
  }
  if (event.type !== "checkout.session.completed" || event.data?.object?.payment_status !== "paid") {
    return new Response(null, { status: 204, headers });
  }
  const editId = event.data.object.client_reference_id ?? "";
  if (!/^[a-f0-9-]{36}$/.test(editId)) return new Response("Invalid edit reference", { status: 400, headers });
  const board = env.BOARD.getByName("taskflow");
  const response = await board.fetch(new Request(new URL("/api/pending-edits", request.url), {
    method: "POST",
    body: JSON.stringify({ editId })
  }));
  // 204 applied, 404 already consumed or unknown; both are acceptable to Stripe.
  return response.status === 204 || response.status === 404
    ? new Response(null, { status: 204, headers })
    : response;
}