import * as z from 'zod/mini';

/** The outcome of authenticating a request: the athlete whose log it may use, or the error response to send. */
export type Authentication = { ok: true; athleteId: string } | { ok: false; response: Response };

const AccessConfigSchema = z.object({
  ACCESS_TEAM_DOMAIN: z.url({ protocol: /^https$/u, hostname: /\.cloudflareaccess\.com$/u }),
  ACCESS_AUD: z.string().check(z.minLength(1)),
  ACCESS_ATHLETES: z.pipe(
    z.pipe(
      z.string(),
      z.transform((value, ctx) => {
        try {
          return JSON.parse(value) as unknown;
        } catch {
          ctx.issues.push({ code: 'custom', message: 'Expected a JSON object', input: value });
          return z.NEVER;
        }
      }),
    ),
    z.record(z.email(), z.string().check(z.minLength(1))),
  ),
});

const HeaderSchema = z.object({ alg: z.literal('RS256'), kid: z.string() });

const ClaimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  nbf: z.optional(z.number()),
  email: z.optional(z.string()),
});

const JwksSchema = z.object({
  keys: z.array(z.object({ kid: z.string(), kty: z.string(), n: z.optional(z.string()), e: z.optional(z.string()) })),
});

const CLOCK_TOLERANCE_S = 60;
const JWKS_MAX_AGE_MS = 60 * 60 * 1000;
const JWKS_MIN_REFETCH_MS = 30 * 1000;
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;

/**
 * Authenticates a request with the Cloudflare Access JWT in `Cf-Access-Jwt-Assertion` and maps the token's email to
 * an athlete id through `ACCESS_ATHLETES`. Returns a 401 response for a missing or invalid token, 403 for a valid
 * token whose email has no athlete, and 500 when the Access settings are missing or malformed. A request to a
 * loopback hostname skips the token check when `DEV_ATHLETE_ID` is set, for `wrangler dev` and tests.
 */
export async function authenticate(request: Request, env: Env): Promise<Authentication> {
  if (env.DEV_ATHLETE_ID !== '' && LOCAL_HOSTNAMES.has(new URL(request.url).hostname)) {
    return { ok: true, athleteId: env.DEV_ATHLETE_ID };
  }

  const config = AccessConfigSchema.safeParse(env);
  if (!config.success) {
    console.error(`Cloudflare Access is not configured: ${z.prettifyError(config.error)}`);
    return reject(500, 'Authentication is not configured');
  }
  const { ACCESS_TEAM_DOMAIN: issuer, ACCESS_AUD: audience, ACCESS_ATHLETES: athletes } = config.data;

  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (token === null) {
    return reject(401, 'Missing Cloudflare Access token');
  }

  const claims = await verifyToken(token, new URL(issuer).origin, audience);
  if (claims === undefined) {
    return reject(401, 'Invalid Cloudflare Access token');
  }

  const email = claims.email?.toLowerCase();
  const athleteId = Object.entries(athletes).find(([allowed]) => allowed.toLowerCase() === email)?.[1];
  if (athleteId === undefined) {
    return reject(403, 'This identity has no training log');
  }
  return { ok: true, athleteId };
}

function reject(status: number, error: string): Authentication {
  return { ok: false, response: Response.json({ error }, { status }) };
}

/** Returns the token's claims if its signature, issuer, audience, and lifetime are valid, otherwise undefined. */
async function verifyToken(
  token: string,
  issuer: string,
  audience: string,
): Promise<z.output<typeof ClaimsSchema> | undefined> {
  const [encodedHeader, encodedClaims, encodedSignature, ...rest] = token.split('.');
  if (encodedHeader === undefined || encodedClaims === undefined || encodedSignature === undefined || rest.length > 0) {
    return undefined;
  }
  const header = HeaderSchema.safeParse(decodeJson(encodedHeader));
  const claims = ClaimsSchema.safeParse(decodeJson(encodedClaims));
  const signature = decodeBase64Url(encodedSignature);
  if (!header.success || !claims.success || signature === undefined) {
    return undefined;
  }

  const key = await signingKey(issuer, header.data.kid);
  if (key === undefined) {
    return undefined;
  }
  const signed = new TextEncoder().encode(`${encodedHeader}.${encodedClaims}`);
  if (!(await crypto.subtle.verify(RS256, key, signature, signed))) {
    return undefined;
  }

  const { iss, aud, exp, nbf } = claims.data;
  const now = Date.now() / 1000;
  const audiences = typeof aud === 'string' ? [aud] : aud;
  if (iss !== issuer || !audiences.includes(audience)) {
    return undefined;
  }
  if (exp + CLOCK_TOLERANCE_S <= now || (nbf !== undefined && nbf - CLOCK_TOLERANCE_S > now)) {
    return undefined;
  }
  return claims.data;
}

function decodeJson(segment: string): unknown {
  const bytes = decodeBase64Url(segment);
  if (bytes === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

function decodeBase64Url(segment: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    return Uint8Array.fromBase64(segment, { alphabet: 'base64url' });
  } catch {
    return undefined;
  }
}

interface KeySet {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
}

// Keyed by team domain. Each isolate keeps the keys for an hour and refetches them early when a token names an
// unknown key id, since Access rotates its signing keys.
const keySets = new Map<string, KeySet>();

async function signingKey(issuer: string, kid: string): Promise<CryptoKey | undefined> {
  const cached = keySets.get(issuer);
  const age = cached === undefined ? Infinity : Date.now() - cached.fetchedAt;
  const known = cached?.keys.has(kid) === true;
  if (age <= JWKS_MAX_AGE_MS && (known || age <= JWKS_MIN_REFETCH_MS)) {
    return cached?.keys.get(kid);
  }
  try {
    const fetched = await fetchKeySet(issuer);
    keySets.set(issuer, fetched);
    return fetched.keys.get(kid);
  } catch (error) {
    console.error(`Failed to fetch Cloudflare Access signing keys: ${String(error)}`);
    return cached?.keys.get(kid);
  }
}

async function fetchKeySet(issuer: string): Promise<KeySet> {
  const response = await fetch(`${issuer}/cdn-cgi/access/certs`);
  if (!response.ok) {
    throw new Error(`The certs endpoint answered ${response.status}`);
  }
  const jwks = JwksSchema.parse(await response.json());
  const entries = await Promise.all(
    jwks.keys.flatMap(({ kid, kty, n, e }) =>
      kty === 'RSA' && n !== undefined && e !== undefined
        ? [crypto.subtle.importKey('jwk', { kty, n, e }, RS256, false, ['verify']).then((key) => [kid, key] as const)]
        : [],
    ),
  );
  return { keys: new Map(entries), fetchedAt: Date.now() };
}
