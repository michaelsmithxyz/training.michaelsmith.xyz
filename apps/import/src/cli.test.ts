import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseAction } from '@michaelsmithxyz/training-model';

const cli = fileURLToPath(new URL('cli.ts', import.meta.url));
const fixtures = fileURLToPath(new URL('fixtures', import.meta.url));

/** Runs the script with `args` and resolves with its exit code and output. */
function run(args: readonly string[], env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [cli, ...args], { env: { ...process.env, ...env } }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, stdout, stderr });
    });
  });
}

test('a dry run prints the review list by kind and the totals per year, and sends nothing', async () => {
  const { code, stdout } = await run([fixtures]);

  assert.equal(code, 0);
  assert.match(stdout, /^Import: 103 sessions, 23 notes, 0 new workout types/mu);
  assert.match(stdout, /^ {2}dayNote \(7\)$/mu);
  assert.match(stdout, /^ {4}2026-weeks-1-13\.csv F22 {2}"Travel" {2}Imported as a day note on 2026-02-13$/mu);
  assert.match(stdout, /^ {2}2026 +30 +103 +634mi +634mi$/mu);
  assert.match(stdout, /Dry run: nothing was sent/u);
});

type ApiRequest = {
  method: string | undefined;
  url: string | undefined;
  token: string | string[] | undefined;
  body: string;
};

/**
 * Starts a fake API on a free port that records every request, answers DELETE with 204, and answers
 * anything else as an applied action with seq 4. Resolves with its base URL, the recorded requests, and
 * a function that stops it.
 */
async function startApi() {
  const requests: ApiRequest[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      requests.push({ method: request.method, url: request.url, token: request.headers['cf-access-token'], body });
      if (request.method === 'DELETE') {
        response.statusCode = 204;
        response.end();
        return;
      }
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ results: [{ id: 'import', status: 'applied', seq: 4 }] }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object', 'the server listens on a TCP port');
  return { url: `http://127.0.0.1:${address.port}`, requests, close: () => server.close() };
}

test('posting sends one importSheet action with the Access token and reports the result', async () => {
  const api = await startApi();
  try {
    const { code, stdout } = await run([fixtures, '--post', '--api', api.url], { CF_ACCESS_TOKEN: 'token-1' });

    assert.equal(code, 0);
    assert.match(stdout, /Imported as action 4/u);
    assert.equal(api.requests.length, 1);
    const [sent] = api.requests;
    assert.equal(sent?.method, 'POST');
    assert.equal(sent?.url, '/api/actions');
    assert.equal(sent?.token, 'token-1');
    const batch: unknown = JSON.parse(sent?.body ?? '');
    assert.ok(typeof batch === 'object' && batch !== null && 'actions' in batch && Array.isArray(batch.actions));
    const actions: unknown[] = batch.actions;
    assert.equal(actions.length, 1);
    const action = parseAction(actions[0]);
    assert.ok(action.success && action.data.name === 'importSheet');
    assert.equal(action.data.args.sessions.length, 103);
  } finally {
    api.close();
  }
});

test('posting with --replace clears the log before sending the import', async () => {
  const api = await startApi();
  try {
    const { code, stdout } = await run([fixtures, '--post', '--replace', '--api', api.url, '--token', 'token-2']);

    assert.equal(code, 0);
    assert.match(stdout, /Imported as action 4/u);
    assert.deepEqual(
      api.requests.map(({ method, url, token }) => ({ method, url, token })),
      [
        { method: 'DELETE', url: '/api/log', token: 'token-2' },
        { method: 'POST', url: '/api/actions', token: 'token-2' },
      ],
    );
  } finally {
    api.close();
  }
});

test('posting without an API URL is a usage error', async () => {
  const { code, stderr } = await run([fixtures, '--post']);
  assert.equal(code, 2);
  assert.match(stderr, /--post requires --api/u);
});
