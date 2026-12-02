import { getDeps } from '@/server/di'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Daily keep-alive, called by Vercel Cron (see vercel.json).
 *
 * Free-tier managed databases get reclaimed when they see no traffic: Supabase paused
 * the previous Postgres after a quiet week, which made every request 500 at boot, and
 * an idle Upstash Redis was deleted. This touches the SQL and KV stores once a day so
 * a week without visitors never looks like abandonment.
 *
 * Authenticated with CRON_SECRET (Vercel sends it as a bearer token). Unset means
 * closed: the route answers 401 rather than being a public write endpoint.
 */
export async function GET(request: Request) {
  const { env, kv, sql, clock } = await getDeps()

  if (env.CRON_SECRET === undefined || request.headers.get('authorization') !== `Bearer ${env.CRON_SECRET}`) {
    return new Response('unauthorized', { status: 401 })
  }

  const result: Record<string, string> = {}

  try {
    await sql.query('SELECT 1')
    result.sql = 'ok'
  } catch (err) {
    result.sql = `error: ${err instanceof Error ? err.message : String(err)}`
  }

  try {
    await kv.set('keepalive:last', String(clock.nowMs()), 60 * 60 * 24 * 3)
    result.kv = `ok (${kv.name})`
  } catch (err) {
    result.kv = `error: ${err instanceof Error ? err.message : String(err)}`
  }

  const ok = Object.values(result).every((v) => v.startsWith('ok'))
  return Response.json({ ok, ...result }, { status: ok ? 200 : 500, headers: { 'cache-control': 'no-store' } })
}
