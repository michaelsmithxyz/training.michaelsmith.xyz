import { ActionSchema } from '@michaelsmithxyz/training-model';
import * as z from 'zod/mini';

export { TrainingLog } from './training-log.ts';

const ActionBatchSchema = z.strictObject({ actions: z.array(ActionSchema) });

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const log = () => env.TRAINING_LOG.get(env.TRAINING_LOG.idFromName(env.ATHLETE_ID));
    switch (pathname) {
      case '/health': {
        if (request.method !== 'GET') return methodNotAllowed('GET');
        return Response.json({ ok: true });
      }
      case '/health/log': {
        if (request.method !== 'GET') return methodNotAllowed('GET');
        return Response.json({ ok: true, ...(await log().health()) });
      }
      case '/actions': {
        if (request.method !== 'POST') return methodNotAllowed('POST');
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return badRequest('The request body is not valid JSON');
        }
        const batch = ActionBatchSchema.safeParse(body);
        if (!batch.success) return badRequest(z.prettifyError(batch.error));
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
