import { z } from 'zod';

// Every setting read from the environment, validated at boot (fail fast with a clear message).
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  WEB_ORIGIN: z.url(),
  DATABASE_URL: z.url(),

  // AI agent
  LLM_PROVIDER: z.enum(['gemini', 'fake']).default('gemini'),
  GEMINI_API_KEY: z.string().optional(),
  // The combination every real audit has run on. On the free tier, gemini-3.5-flash with
  // thinking "low" timed out on every call from the live demo (2 min each, no reply).
  LLM_MODEL: z.string().default('gemini-3.5-flash-lite'),
  LLM_THINKING: z.enum(['default', 'off', 'low', 'high']).default('default'),
  AGENT_MAX_STEPS: z.coerce.number().int().min(3).max(40).default(14),

  // Tools
  PAGESPEED_API_KEY: z.string().optional(),
  FETCH_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15_000),
  // SSRF guard: audits must never reach private networks, localhost or cloud metadata
  // endpoints. Tests audit a local fixture site, so they may allow LOOPBACK ONLY (127.0.0.1/::1);
  // private ranges and 169.254.169.254 stay blocked even then.
  ALLOW_LOOPBACK: bool.default(false),

  // Abuse guards: audits are public (no login)
  AUDITS_PER_IP_PER_HOUR: z.coerce.number().int().min(1).default(10),
  AUDITS_PER_DAY: z.coerce.number().int().min(1).default(300),
  IP_HASH_SALT: z.string().default('sitedoctor-dev-salt'), // set a random value in production
}).superRefine((env, ctx) => {
  if (env.LLM_PROVIDER === 'gemini' && !env.GEMINI_API_KEY) {
    ctx.addIssue({ code: 'custom', path: ['GEMINI_API_KEY'], message: 'Required when LLM_PROVIDER=gemini' });
  }
  if (env.NODE_ENV === 'production' && env.ALLOW_LOOPBACK) {
    ctx.addIssue({ code: 'custom', path: ['ALLOW_LOOPBACK'], message: 'Must be false in production (SSRF)' });
  }
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    console.error('Invalid environment configuration:\n' + z.prettifyError(result.error));
    process.exit(1);
  }
  return result.data;
}
