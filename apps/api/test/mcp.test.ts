import type { Action } from '@michaelsmithxyz/training-model';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import worker from '../src/index.ts';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

function workerFetch(athlete: string) {
  return (input: string | URL | Request, init?: RequestInit) =>
    worker.fetch(
      new IncomingRequest(new Request(input, init)),
      { ...env, DEV_ATHLETE_ID: athlete },
      createExecutionContext(),
    );
}

async function connect(athlete: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch: workerFetch(athlete) }),
  );
  return client;
}

const DEFAULT_TYPES = [
  'EASY',
  'THRESHOLD',
  'LONG',
  'SPEED',
  'SPECIFIC',
  'SPECIFIC SPEED',
  'SUPPORTIVE SPEED',
  'SPECIFIC ENDURANCE',
  'SUPPORTIVE ENDURANCE',
  'BASE',
  'RACE',
];

/** Calls a tool and returns whether it failed along with its text output. */
async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string }> {
  const result = await client.callTool({ name, arguments: args });
  const [content] = result.content;
  return { isError: result.isError === true, text: content?.type === 'text' ? content.text : '' };
}

async function getLog(client: Client, from: string, to: string): Promise<unknown> {
  const { isError, text } = await call(client, 'get_log', { from, to });
  expect(isError).toBe(false);
  return JSON.parse(text);
}

async function post(athlete: string, actions: readonly Action[]): Promise<void> {
  const response = await workerFetch(athlete)('http://localhost/api/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actions }),
  });
  expect(response.status).toBe(200);
}

let nextId = 0;
function envelope() {
  nextId += 1;
  return { id: `a${nextId}`, version: 1, createdAt: '2026-12-19T12:00:00Z' } as const;
}

describe('MCP get_log', () => {
  it('returns sessions grouped by day with type names, miles, and durations, plus day and week notes', async () => {
    const athlete = 'mcp-log';
    await post(athlete, [
      {
        ...envelope(),
        name: 'createSession',
        args: {
          id: 'workout',
          date: '2026-12-15',
          position: 0,
          planned: { typeId: 'easy', distanceM: 8 * 1609.344, description: '4x2400 w/ 90″' },
        },
      },
      {
        ...envelope(),
        name: 'patchDetail',
        args: { sessionId: 'workout', kind: 'actual', fields: { distanceM: 8.25 * 1609.344, durationS: 3725 } },
      },
      { ...envelope(), name: 'patchSession', args: { id: 'workout', notes: '7:58, 7:55, 7:51' } },
      {
        ...envelope(),
        name: 'createSession',
        args: { id: 'lift', date: '2026-12-15', position: 1, sport: 'strength' },
      },
      { ...envelope(), name: 'createSession', args: { id: 'missed', date: '2026-12-17', position: 0 } },
      { ...envelope(), name: 'patchSession', args: { id: 'missed', skipped: true } },
      { ...envelope(), name: 'createSession', args: { id: 'outside', date: '2026-12-21', position: 0 } },
      { ...envelope(), name: 'setNote', args: { scope: 'day', date: '2026-12-16', body: 'Travel' } },
      { ...envelope(), name: 'setNote', args: { scope: 'week', date: '2026-12-14', body: 'Cutback week' } },
    ]);
    const client = await connect(athlete);

    const log = await getLog(client, '2026-12-14', '2026-12-20');

    expect(log).toEqual({
      days: [
        {
          date: '2026-12-15',
          sessions: [
            {
              id: 'workout',
              sport: 'run',
              planned: { type: 'EASY', distanceMi: 8, description: '4x2400 w/ 90″' },
              actual: { distanceMi: 8.25, duration: '1:02:05' },
              notes: '7:58, 7:55, 7:51',
            },
            { id: 'lift', sport: 'strength' },
          ],
        },
        { date: '2026-12-16', note: 'Travel', sessions: [] },
        { date: '2026-12-17', sessions: [{ id: 'missed', sport: 'run', skipped: true }] },
      ],
      weekNotes: [{ weekOf: '2026-12-14', body: 'Cutback week' }],
      workoutTypes: DEFAULT_TYPES,
    });
  });

  it('advertises the date range as required string arguments', async () => {
    const client = await connect('mcp-list');

    const { tools } = await client.listTools();

    expect(tools.find((tool) => tool.name === 'get_log')?.inputSchema).toMatchObject({
      type: 'object',
      properties: { from: { type: 'string' }, to: { type: 'string' } },
      required: ['from', 'to'],
    });
  });

  it('rejects reversed ranges and ranges longer than a year', async () => {
    const client = await connect('mcp-bad-range');

    const reversed = await call(client, 'get_log', { from: '2026-12-20', to: '2026-12-14' });
    const tooLong = await call(client, 'get_log', { from: '2025-01-01', to: '2026-01-02' });
    const leapYear = await call(client, 'get_log', { from: '2028-01-01', to: '2028-12-31' });

    expect(reversed.isError).toBe(true);
    expect(tooLong.isError).toBe(true);
    expect(leapYear.isError).toBe(false);
  });

  it('requires Cloudflare Access outside local development', async () => {
    const response = await worker.fetch(
      new IncomingRequest('https://training.example.com/mcp', { method: 'POST' }),
      env,
      createExecutionContext(),
    );

    expect(response.status).toBe(401);
  });
});

describe('MCP write tools', () => {
  it('creates, edits, and deletes sessions and notes in the units get_log returns', async () => {
    const client = await connect('mcp-write');

    const created = await call(client, 'create_session', {
      date: '2026-12-15',
      planned: { type: 'threshold', distanceMi: 10, description: '4x2400 w/ 90″' },
    });
    const strength = await call(client, 'create_session', { date: '2026-12-15', sport: 'strength' });
    const id = /Created session (\S+) /u.exec(created.text)?.[1] ?? '';
    const strengthId = /Created session (\S+) /u.exec(strength.text)?.[1] ?? '';
    const updated = await call(client, 'update_session', {
      id,
      notes: '9:01, 9:02, 9:02, 8:52',
      planned: { description: null },
      actual: { distanceMi: 9.5, duration: '1:02:30' },
    });
    const note = await call(client, 'set_note', { scope: 'week', date: '2026-12-17', body: 'Felt strong' });

    expect([created.isError, updated.isError, note.isError]).toEqual([false, false, false]);
    expect(await getLog(client, '2026-12-14', '2026-12-20')).toMatchObject({
      days: [
        {
          date: '2026-12-15',
          sessions: [
            {
              id,
              sport: 'run',
              planned: { type: 'THRESHOLD', distanceMi: 10 },
              actual: { distanceMi: 9.5, duration: '1:02:30' },
              notes: '9:01, 9:02, 9:02, 8:52',
            },
            { sport: 'strength' },
          ],
        },
      ],
      weekNotes: [{ weekOf: '2026-12-14', body: 'Felt strong' }],
    });

    await call(client, 'update_session', { id, actual: null, skipped: true });
    const afterSkip = await getLog(client, '2026-12-15', '2026-12-15');
    await call(client, 'delete_session', { id });
    await call(client, 'set_note', { scope: 'week', date: '2026-12-14', body: '' });

    expect(afterSkip).toEqual({
      days: [
        {
          date: '2026-12-15',
          sessions: [
            {
              id,
              sport: 'run',
              skipped: true,
              planned: { type: 'THRESHOLD', distanceMi: 10 },
              notes: '9:01, 9:02, 9:02, 8:52',
            },
            { id: strengthId, sport: 'strength' },
          ],
        },
      ],
      weekNotes: [{ weekOf: '2026-12-14', body: 'Felt strong' }],
      workoutTypes: DEFAULT_TYPES,
    });
    expect(await getLog(client, '2026-12-14', '2026-12-20')).toMatchObject({
      days: [{ date: '2026-12-15', sessions: [{ sport: 'strength' }] }],
      weekNotes: [],
    });
  });

  it('reports bad input and rejected edits as tool errors without changing the log', async () => {
    const client = await connect('mcp-write-errors');

    const unknownType = await call(client, 'create_session', { date: '2026-12-15', planned: { type: 'TEMPO' } });
    const badDuration = await call(client, 'create_session', { date: '2026-12-15', planned: { duration: 'an hour' } });
    const missing = await call(client, 'update_session', { id: 'missing', notes: 'x' });

    expect(unknownType.isError).toBe(true);
    expect(unknownType.text).toContain('EASY, THRESHOLD, LONG');
    expect(badDuration.isError).toBe(true);
    expect(missing.isError).toBe(true);
    expect(await getLog(client, '2026-12-14', '2026-12-20')).toMatchObject({ days: [] });
  });
});
