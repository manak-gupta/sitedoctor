import type { Config } from '../config.ts';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    NODE_ENV: 'test',
    PORT: 0,
    LOG_LEVEL: 'fatal',
    WEB_ORIGIN: 'http://localhost:5175',
    DATABASE_URL: 'postgres://unused/db',
    LLM_PROVIDER: 'fake',
    GEMINI_API_KEY: undefined,
    LLM_MODEL: 'fake',
    LLM_THINKING: 'default',
    AGENT_MAX_STEPS: 8,
    PAGESPEED_API_KEY: undefined,
    FETCH_TIMEOUT_MS: 5_000,
    ALLOW_LOOPBACK: true,           // tests audit a local fixture site
    AUDITS_PER_IP_PER_HOUR: 1000,
    AUDITS_PER_DAY: 100_000,
    IP_HASH_SALT: 'test',
    ...overrides,
  };
}
