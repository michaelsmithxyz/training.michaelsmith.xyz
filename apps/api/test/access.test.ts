import { createExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import worker from '../src/index.ts';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const TEAM_DOMAIN = 'https://training-test.cloudflareaccess.com';
const AUD = 'test-application-aud';
const CERTS_URL = `${TEAM_DOMAIN}/cdn-cgi/access/certs`;
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;

// Deployed configuration: Access settings filled in and the local bypass off.
const accessEnv: Env = {
  ...env,
  ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
  ACCESS_AUD: AUD,
  ACCESS_ATHLETES: JSON.stringify({ 'Runner@Example.com': 'access-runner' }),
  DEV_ATHLETE_ID: '',
};

async function generateKey(): Promise<CryptoKeyPair> {
  const params = { ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
  const pair = await crypto.subtle.generateKey(params, true, ['sign', 'verify']);
  if (!('privateKey' in pair)) {
    throw new TypeError('Expected RSA key generation to return a key pair');
  }
  return pair;
}

function encode(value: object): string {
  return new TextEncoder().encode(JSON.stringify(value)).toBase64({ alphabet: 'base64url', omitPadding: true });
}

async function sign(key: CryptoKey, kid: string, payload: object): Promise<string> {
  const unsigned = `${encode({ alg: 'RS256', kid, typ: 'JWT' })}.${encode(payload)}`;
  const signature = await crypto.subtle.sign(RS256, key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${new Uint8Array(signature).toBase64({ alphabet: 'base64url', omitPadding: true })}`;
}

function claims(overrides: object = {}): object {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: TEAM_DOMAIN,
    aud: [AUD],
    email: 'runner@example.com',
    sub: 'b2c7c9f4-1d1e-4c39-9a52-f1c8b8a1a0de',
    iat: now,
    nbf: now,
    exp: now + 3600,
    type: 'app',
    ...overrides,
  };
}

function request(path: string, token?: string, requestEnv: Env = accessEnv): Promise<Response> {
  const headers = new Headers(token === undefined ? {} : { 'Cf-Access-Jwt-Assertion': token });
  return worker.fetch(
    new IncomingRequest(`https://training.example.com${path}`, { headers }),
    requestEnv,
    createExecutionContext(),
  );
}

let signingKey: CryptoKeyPair;
let otherKey: CryptoKeyPair;
let publishedKeys: { kid: string; key: CryptoKey }[];

beforeAll(async () => {
  signingKey = await generateKey();
  otherKey = await generateKey();
});

// Answers the Worker's request for the team's signing keys with the keys in `publishedKeys`; any other outbound
// request fails the test.
beforeEach(() => {
  publishedKeys = [{ kid: 'key-1', key: signingKey.publicKey }];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const outbound = new Request(input, init);
    if (outbound.url !== CERTS_URL) {
      throw new Error(`Unexpected request to ${outbound.url}`);
    }
    const keys = await Promise.all(
      publishedKeys.map(async ({ kid, key }) => {
        const jwk = await crypto.subtle.exportKey('jwk', key);
        if (jwk instanceof ArrayBuffer) {
          throw new TypeError('Expected a JWK export');
        }
        const { kty, n, e } = jwk;
        return { kid, kty, alg: 'RS256', use: 'sig', n, e };
      }),
    );
    return Response.json({ keys });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Cloudflare Access authentication', () => {
  it("serves the log of the token's athlete, matching the email case-insensitively", async () => {
    const response = await request(
      '/api/health/log',
      await sign(signingKey.privateKey, 'key-1', claims({ email: 'RUNNER@example.com' })),
    );
    expect(response.status).toBe(200);

    // The Worker routed to the mapped athlete's Durable Object, so it sees the same data as a direct snapshot.
    const snapshot = await request(
      '/api/snapshot?from=2026-12-14&to=2026-12-20',
      await sign(signingKey.privateKey, 'key-1', claims()),
    );
    expect(snapshot.status).toBe(200);
    const direct = await exports.TrainingLog.getByName('access-runner').snapshot('2026-12-14', '2026-12-20');
    expect(await snapshot.json()).toEqual(direct);
  });

  it('keeps the health check public', async () => {
    const response = await request('/api/health', undefined, { ...accessEnv, ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' });
    expect(response.status).toBe(200);
  });

  it('rejects a request without a token', async () => {
    const response = await request('/api/health/log');
    expect(response.status).toBe(401);
  });

  it('rejects tokens with a bad signature, the wrong audience or issuer, or an expired lifetime', async () => {
    const now = Math.floor(Date.now() / 1000);
    const tokens = {
      forgedSignature: await sign(otherKey.privateKey, 'key-1', claims()),
      wrongAudience: await sign(signingKey.privateKey, 'key-1', claims({ aud: ['another-application'] })),
      wrongIssuer: await sign(
        signingKey.privateKey,
        'key-1',
        claims({ iss: 'https://other-team.cloudflareaccess.com' }),
      ),
      expired: await sign(
        signingKey.privateKey,
        'key-1',
        claims({ iat: now - 7200, nbf: now - 7200, exp: now - 3600 }),
      ),
      notYetValid: await sign(signingKey.privateKey, 'key-1', claims({ nbf: now + 3600 })),
      unknownKey: await sign(otherKey.privateKey, 'key-unknown', claims()),
      malformed: 'not-a-jwt',
    };
    const statuses = Object.fromEntries(
      await Promise.all(
        Object.entries(tokens).map(async ([name, token]): Promise<[string, number]> => [
          name,
          (await request('/api/health/log', token)).status,
        ]),
      ),
    );
    expect(statuses).toEqual(Object.fromEntries(Object.keys(tokens).map((name) => [name, 401])));
  });

  it('forbids a valid token whose email has no athlete', async () => {
    const stranger = await request(
      '/api/health/log',
      await sign(signingKey.privateKey, 'key-1', claims({ email: 'stranger@example.com' })),
    );
    expect(stranger.status).toBe(403);

    // Service tokens carry no email.
    const serviceToken = await request(
      '/api/health/log',
      await sign(signingKey.privateKey, 'key-1', claims({ email: undefined })),
    );
    expect(serviceToken.status).toBe(403);
  });

  it('accepts tokens signed with a rotated key', async () => {
    const token = await sign(signingKey.privateKey, 'key-1', claims());
    expect((await request('/api/health/log', token)).status).toBe(200);

    publishedKeys = [{ kid: 'key-2', key: otherKey.publicKey }];
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });
    const rotated = await sign(otherKey.privateKey, 'key-2', claims());
    expect((await request('/api/health/log', rotated)).status).toBe(200);
  });

  it('rejects every authenticated route when Access is not configured', async () => {
    const token = await sign(signingKey.privateKey, 'key-1', claims());
    const unconfigured = await Promise.all(
      (['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD', 'ACCESS_ATHLETES'] as const).map(
        async (missing) => (await request('/api/health/log', token, { ...accessEnv, [missing]: '' })).status,
      ),
    );
    expect(unconfigured).toEqual([500, 500, 500]);
  });

  it('skips Access only for loopback requests when the local bypass is set', async () => {
    const devEnv = { ...accessEnv, DEV_ATHLETE_ID: 'access-dev' };
    const local = await worker.fetch(
      new IncomingRequest('http://localhost/api/health/log'),
      devEnv,
      createExecutionContext(),
    );
    expect(local.status).toBe(200);

    const remote = await request('/api/health/log', undefined, devEnv);
    expect(remote.status).toBe(401);
  });
});
