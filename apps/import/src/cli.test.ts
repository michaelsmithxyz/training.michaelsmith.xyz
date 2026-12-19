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

test('posting sends one importSheet action with the Access token and reports the result', async () => {
  const requests: { url: string | undefined; token: string | string[] | undefined; body: string }[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      requests.push({ url: request.url, token: request.headers['cf-access-token'], body });
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ results: [{ id: 'import', status: 'applied', seq: 4 }] }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object', 'the server listens on a TCP port');
    const { port } = address;
    const { code, stdout } = await run([fixtures, '--post', '--api', `http://127.0.0.1:${port}`], {
      CF_ACCESS_TOKEN: 'token-1',
    });

    assert.equal(code, 0);
    assert.match(stdout, /Imported as action 4/u);
    assert.equal(requests.length, 1);
    const [sent] = requests;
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
    server.close();
  }
});

test('posting without an API URL is a usage error', async () => {
  const { code, stderr } = await run([fixtures, '--post']);
  assert.equal(code, 2);
  assert.match(stderr, /--post requires --api/u);
});
