export { TrainingLog } from './training-log.ts';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method !== 'GET') {
      return new Response('Method Not Allowed', { status: 405 });
    }
    switch (pathname) {
      case '/health': {
        return Response.json({ ok: true });
      }
      case '/health/log': {
        const log = env.TRAINING_LOG.get(env.TRAINING_LOG.idFromName(env.ATHLETE_ID));
        return Response.json({ ok: true, ...(await log.health()) });
      }
      default: {
        return new Response('Not Found', { status: 404 });
      }
    }
  },
} satisfies ExportedHandler<Env>;
