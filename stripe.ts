// Optional automatic donation promotion. Off unless STRIPE_WEBHOOK_SECRET is set.
// The static Payment Link used by the My Ideas page cannot be verified; a Stripe
// Checkout Session with this webhook lets payments promote ideas directly.

import { compareRank, isRank, promoteRank } from "./rank.js";

interface StripeEnv {
  STRIPE_WEBHOOK_SECRET?: string;
  BOARD: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
}

interface Idea {
  id: string;
  title: string;
  rank?: string;
}

const headers = { "Cache-Control": "no-store" };

export function stripeWebhookConfigured(env: StripeEnv) {
  return Boolean(env.STRIPE_WEBHOOK_SECRET);
}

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
  const ideaId = event.data.object.client_reference_id ?? "";
  if (!/^[a-f0-9-]{36}$/.test(ideaId)) return new Response("Invalid idea reference", { status: 400, headers });
  const board = env.BOARD.getByName("taskflow");
  const endpoint = new URL("/api/board", request.url);
  const { tasks } = await (await board.fetch(new Request(endpoint))).json() as { tasks: Idea[] };
  const idea = tasks.find(task => task.id === ideaId);
  if (!idea) return new Response("Idea not found.", { status: 404, headers });
  // Mirror my-ideas.ts: move the idea one position up within the ranked list.
  const ranked = tasks.filter(task => isRank(task.rank)).sort(compareRank);
  const rank = promoteRank(ranked, idea);
  if (!rank) return new Response(null, { status: 204, headers });
  const response = await board.fetch(new Request(endpoint, {
    method: "POST",
    body: JSON.stringify([{ id: crypto.randomUUID(), type: "patch", taskId: ideaId, patch: { rank } }])
  }));
  return response.ok ? new Response(null, { status: 204, headers }) : response;
}