import { parseAction } from '@michaelsmithxyz/training-model';
import { listDurableObjectIds } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('api worker', () => {
  it('answers the health check without touching the log', async () => {
    const response = await exports.default.fetch('http://localhost/api/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("reaches the athlete's training log and its SQLite storage", async () => {
    const response = await exports.default.fetch('http://localhost/api/health/log');
    expect(response.status).toBe(200);
    const body = await response.json<{ ok: boolean; databaseBytes: number }>();
    expect(body.ok).toBe(true);
    expect(body.databaseBytes).toBeGreaterThan(0);

    const ids = await listDurableObjectIds(env.TRAINING_LOG);
    expect(ids.map(String)).toEqual([env.TRAINING_LOG.idFromName(env.DEV_ATHLETE_ID).toString()]);
  });

  it('rejects unknown routes and methods', async () => {
    expect((await exports.default.fetch('http://localhost/api/nope')).status).toBe(404);
    expect((await exports.default.fetch('http://localhost/snapshot?from=2026-01-01&to=2026-01-31')).status).toBe(404);
    expect((await exports.default.fetch('http://localhost/api/health', { method: 'POST' })).status).toBe(405);
  });

  it('runs the shared model package inside the Workers runtime', () => {
    const result = parseAction({
      id: 'a1',
      name: 'setNote',
      version: 1,
      createdAt: '2026-12-14T08:00:00Z',
      args: { scope: 'week', date: '2026-12-14', body: 'Base week' },
    });
    expect(result.success).toBe(true);
  });
});
