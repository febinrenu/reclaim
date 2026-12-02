/**
 * The ONLY file in the codebase permitted to read process.env.
 * ESLint boundary rule 3 enforces that.
 *
 * The governing principle: every variable is optional. A missing credential is
 * never a startup error. It selects a local adapter and is reported in the boot
 * banner. That is what makes `git clone && npm install && npm run dev` work with
 * an empty environment, which the spec identifies as the single highest-leverage
 * property of the repository.
 */
import { z } from 'zod'

/** Treat empty and whitespace-only strings as absent, which is what a blank .env line means. */
const blankToUndefined = (v: unknown): unknown =>
  typeof v === 'string' && v.trim() === '' ? undefined : v

const optionalStr = z.preprocess(blankToUndefined, z.string().min(1).optional())

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  DATABASE_URL: optionalStr,

  UPSTASH_REDIS_REST_URL: optionalStr,
  UPSTASH_REDIS_REST_TOKEN: optionalStr,

  /**
   * Vercel Cron sends this as `Authorization: Bearer <CRON_SECRET>`. The keep-alive
   * route refuses every request when it is unset, so it is never an open endpoint.
   */
  CRON_SECRET: optionalStr,

  GROQ_API_KEY: optionalStr,
  GROQ_MODEL: z.preprocess(blankToUndefined, z.string().min(1).default('openai/gpt-oss-20b')),

  RAZORPAY_KEY_ID: optionalStr,
  RAZORPAY_KEY_SECRET: optionalStr,
  RAZORPAY_WEBHOOK_SECRET: optionalStr,

  EXECUTOR_MODE: z.preprocess(blankToUndefined, z.enum(['dry_run', 'live', 'auto']).default('dry_run')),
  EXECUTOR_LIVE_BUDGET: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : undefined),
    z.number().int().min(0).default(5),
  ),

  // Explicit adapter overrides. Normally unnecessary; auto-detection handles it.
  DB_DRIVER: z.preprocess(blankToUndefined, z.enum(['pglite', 'postgres']).optional()),
  KV_DRIVER: z.preprocess(blankToUndefined, z.enum(['memory', 'postgres', 'upstash']).optional()),
  LLM_DRIVER: z.preprocess(blankToUndefined, z.enum(['template', 'groq']).optional()),
  PAYMENTS_DRIVER: z.preprocess(blankToUndefined, z.enum(['simulator', 'razorpay']).optional()),

  PGLITE_DATA_DIR: z.preprocess(blankToUndefined, z.string().min(1).default('.data/pglite')),
  LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(['debug', 'info', 'warn', 'error']).default('info')),

  /**
   * node-pg's own default (10) was measured, for real, to be the actual
   * throughput bottleneck under concurrent load against a real remote Postgres
   * (docs/LOAD_TEST.md): 500 events at 50-way concurrency queued behind 10
   * connections and pushed webhook-route p95 to ~15s. Raised here rather than
   * hardcoded in node-pg.ts so it stays tunable per deployment without a code
   * change — a managed Postgres' own connection ceiling (Supabase's free tier
   * direct connection allows 60) is the real constraint, not this project's.
   */
  DB_POOL_MAX: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : undefined),
    z.number().int().min(1).default(20),
  ),

  /**
   * Deliberate crash injection, so the durability story is reproducible on camera
   * rather than dependent on landing a kill at the right microsecond.
   * See BUILD_PLAN.md 5.6.
   */
  RECLAIM_CRASH_AFTER: z.preprocess(blankToUndefined, z.enum(['intent', 'claim', 'settle']).optional()),

  /**
   * For the crash-recovery demo: a standalone `npm run worker` process needs to
   * be the *only* worker claiming jobs, or which process lands the crash-designated
   * job becomes a race — fine functionally (SKIP LOCKED makes it safe either way),
   * but it breaks the demo's reproducibility. Set on the `next dev` process during
   * that demo beat only; there is no reason to set it otherwise, since the embedded
   * worker racing a standalone one is exactly what BUILD_PLAN.md §5.7's SKIP LOCKED
   * design is for. Requires DATABASE_URL: PGlite is single-process and cannot
   * support `next dev` and a standalone worker holding the same file open at once,
   * with or without this flag.
   */
  DISABLE_EMBEDDED_WORKER: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() === '1' || v.trim().toLowerCase() === 'true' : false),
    z.boolean().default(false),
  ),

  /**
   * A single CONSENTED recipient for real Payment Link notifications, and the only way
   * this project will ever send a message to a real address.
   *
   * The language layer has always drafted a real recovery message and then thrown it
   * away: `createRazorpayPayments` hardcoded `notify: { sms: false, email: false }`, so
   * WHATSAPP_NUDGE and PAYMENT_LINK produced copy nobody received. That was the right
   * default and a real capability gap — "we can write the message" is a weaker claim than
   * "the message arrives".
   *
   * It stays off unless one of these is set, because this repository's constitutional
   * constraints include "no unsolicited messages to real phone numbers or email
   * addresses" (README, Constraints held throughout) and the customers in every scenario
   * here are synthetic. Notifying "the customer" would mean notifying a fabricated
   * contact, or worse, whatever real string happened to be in the field.
   *
   * So delivery is proven against an address whose owner has agreed to receive it — the
   * operator's own — rather than inferred. Set one or both:
   *
   *   RECLAIM_NOTIFY_EMAIL=you@example.com
   *   RECLAIM_NOTIFY_CONTACT=+919876543210
   *
   * Absent (the default) reproduces today's behaviour exactly: no notification, and no
   * contact detail sent to Razorpay at all.
   */
  RECLAIM_NOTIFY_EMAIL: optionalStr,
  RECLAIM_NOTIFY_CONTACT: optionalStr,

  /**
   * Set this on a publicly-reachable deployment. It changes two things, both of
   * which are safe-by-default locally and unsafe-by-default on the open internet:
   *
   *   1. `/api/health` stops publishing each port's `target`. Locally that field is
   *      genuinely useful (it names the PGlite directory, the Groq model, the
   *      Postgres host), which is why it exists; on a public URL it is free
   *      reconnaissance — it was disclosing a real Supabase hostname and a real
   *      Upstash hostname to anyone who asked. Adapter names and live flags still
   *      come through, so the endpoint stays useful for its actual purpose.
   *   2. `/api/dev/*` stops responding at all (404). Those routes exist for
   *      `scripts/replay.ts` to ask the running server questions instead of opening
   *      a second connection to an embedded single-process database. They are
   *      unauthenticated and named "dev"; before this flag, nothing but the name
   *      stopped them answering in a production build.
   *
   * NOT gated on NODE_ENV deliberately: the documented local demo path runs a real
   * production build (`npm run build && npm start`), so keying this off NODE_ENV
   * would break the demo it exists to protect. It is an explicit deployment choice.
   */
  RECLAIM_PUBLIC_INSTANCE: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() === '1' || v.trim().toLowerCase() === 'true' : false),
    z.boolean().default(false),
  ),

  /**
   * How many `ESCALATE_HUMAN`/`SEND_REMINDER`-family escalations per calendar
   * day (IST) a merchant's ops team can actually staff, per scenario. `decide()`
   * treats this as a hard feasibility constraint on the escalation action, the
   * same kind as the risk gate — not a cost an amount can out-compete — because
   * an unbounded escalation rate is not a real operating point: README's own
   * measured 91.6% escalation share on the demo split is what an *unconstrained*
   * policy recommends, not what any ops team could staff.
   *
   * Absent (the default) means unbounded, reproducing every published number in
   * this repository exactly — the numbers were measured against the
   * unconstrained policy and stay true. Set this to see the constrained one
   * instead: `scripts/data/escalation_budget_sweep.py` sweeps this exact knob
   * offline and reports where net recovery peaks.
   */
  RECLAIM_ESCALATION_DAILY_BUDGET: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : undefined),
    z.number().int().min(0).optional(),
  ),
})

export type Env = z.infer<typeof EnvSchema>

/**
 * A live Razorpay key would let a demo move real money. There is no legitimate
 * reason for one to be present, so this is a hard refusal rather than a warning.
 */
function refuseLiveKeys(env: Env): void {
  if (env.RAZORPAY_KEY_ID?.startsWith('rzp_live_')) {
    throw new Error(
      'RAZORPAY_KEY_ID is a LIVE key. Reclaim refuses to start with live credentials. ' +
        'Use a test key (rzp_test_...). Rotate this key now if it was committed anywhere.',
    )
  }
}

let cached: Env | null = null

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  if (cached !== null && source === process.env) return cached

  const parsed = EnvSchema.safeParse(source)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n')
    throw new Error(`Invalid environment:\n${detail}`)
  }

  refuseLiveKeys(parsed.data)
  if (source === process.env) cached = parsed.data
  return parsed.data
}

/** Test-only, so one test's environment cannot leak into the next. */
export function resetEnvCache(): void {
  cached = null
}
