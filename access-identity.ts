const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

function decodeBase64Url(value: string) {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0));
}

export async function accessIdentity(request: Request, issuer?: string, audience?: string) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || !issuer || !audience) return null;
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some(part => !/^[\w-]+$/.test(part))) return null;
    const [header, payload, signature] = parts;
    const { alg, kid } = JSON.parse(textDecoder.decode(decodeBase64Url(header)));
    const claims = JSON.parse(textDecoder.decode(decodeBase64Url(payload)));
    const now = Math.floor(Date.now() / 1000);
    if (alg !== "RS256" || typeof kid !== "string" || claims.iss !== issuer ||
        !Array.isArray(claims.aud) || !claims.aud.includes(audience) ||
        !Number.isFinite(claims.exp) || claims.exp <= now ||
        (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now)) ||
        typeof claims.sub !== "string" || !claims.sub || typeof claims.email !== "string" || !claims.email || claims.type !== "app") return null;
    const response = await fetch(new URL("/cdn-cgi/access/certs", issuer));
    if (!response.ok) return null;
    const { keys } = await response.json();
    const jwk = keys.find((key: JsonWebKey & { kid?: string }) => key.kid === kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
    const verified = await crypto.subtle.verify(algorithm, key, decodeBase64Url(signature), textEncoder.encode(header + "." + payload));
    return verified ? { subject: claims.sub as string, email: claims.email as string } : null;
  } catch {
    return null;
  }
}
