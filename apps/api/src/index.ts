import { ActionSchema } from '@michaelsmithxyz/training-model';
import * as z from 'zod/mini';

import { authenticate } from './access.ts';
import { handleMcp } from './mcp.ts';

export { TrainingLog } from './training-log.ts';

const ActionBatchSchema = z.strictObject({ actions: z.array(ActionSchema) });

const SnapshotQuerySchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .check(z.refine(({ from, to }) => from <= to, { message: '`from` must not be after `to`', path: ['to'] }));

const DEFAULT_ACTION_PAGE = 200;
const MAX_ACTION_PAGE = 1000;

const Count = z.pipe(z.string().check(z.regex(/^\d{1,15}$/u, 'Expected a non-negative integer')), z.transform(Number));

const ActionsQuerySchema = z.object({
  since: Count,
  limit: z.optional(z.pipe(Count, z.number().check(z.minimum(1)))),
});

export default {
  async fetch(request, env, ctx) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === '/mcp') {
      const auth = await authenticate(request, env);
      if (!auth.ok) {
        return auth.response;
      }
      const log = ctx.exports.TrainingLog.getByName(auth.athleteId);
      return handleMcp(request, {
        snapshot: (from, to) => log.snapshot(from, to),
        workoutTypes: () => log.workoutTypes(),
        applyActions: (actions) => log.applyActions(actions),
      });
    }
    // Static assets serve every other path; cloudflare.config.ts sends only /api/* and /mcp to the Worker.
    if (!pathname.startsWith('/api/')) {
      return new Response('Not Found', { status: 404 });
    }
    const path = pathname.slice('/api'.length);
    if (path === '/health') {
      if (request.method !== 'GET') {
        return methodNotAllowed('GET');
      }
      return Response.json({ ok: true });
    }

    const auth = await authenticate(request, env);
    if (!auth.ok) {
      return auth.response;
    }
    const log = () => ctx.exports.TrainingLog.getByName(auth.athleteId);
    switch (path) {
      case '/health/log': {
        if (request.method !== 'GET') {
          return methodNotAllowed('GET');
        }
        return Response.json({ ok: true, ...(await log().health()) });
      }
      case '/log': {
        if (request.method !== 'DELETE') {
          return methodNotAllowed('DELETE');
        }
        await log().reset();
        return new Response(null, { status: 204 });
      }
      case '/snapshot': {
        if (request.method !== 'GET') {
          return methodNotAllowed('GET');
        }
        const query = SnapshotQuerySchema.safeParse(Object.fromEntries(searchParams));
        if (!query.success) {
          return badRequest(z.prettifyError(query.error));
        }
        return Response.json(await log().snapshot(query.data.from, query.data.to));
      }
      case '/actions': {
        if (request.method === 'GET') {
          const query = ActionsQuerySchema.safeParse(Object.fromEntries(searchParams));
          if (!query.success) {
            return badRequest(z.prettifyError(query.error));
          }
          const { since, limit = DEFAULT_ACTION_PAGE } = query.data;
          return Response.json(await log().actionsSince(since, Math.min(limit, MAX_ACTION_PAGE)));
        }
        if (request.method !== 'POST') {
          return methodNotAllowed('GET, POST');
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return badRequest('The request body is not valid JSON');
        }
        const batch = ActionBatchSchema.safeParse(body);
        if (!batch.success) {
          return badRequest(z.prettifyError(batch.error));
        }
        return Response.json({ results: await log().applyActions(batch.data.actions) });
      }
      default: {
        return new Response('Not Found', { status: 404 });
      }
    }
  },
} satisfies ExportedHandler<Env>;

function methodNotAllowed(allow: string): Response {
  return new Response('Method Not Allowed', { status: 405, headers: { Allow: allow } });
}

function badRequest(error: string): Response {
  return Response.json({ error }, { status: 400 });
}
