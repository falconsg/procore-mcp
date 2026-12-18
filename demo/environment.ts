/** Run the real server code on a laptop: SQLite in memory, the made-up contractor, no accounts and no keys. */
import { DatabaseSync } from 'node:sqlite';
import { randomToken } from '../src/crypto';
import type { Env, Person } from '../src/env';
import { finishSignIn } from '../src/procore/connection';
import { buildServices, type Services } from '../src/services';
import { type Sql, type Vault, VaultStore } from '../src/vault/store';
import { DEMO_COMPANY, FakeProcore, PEOPLE } from './fake-procore';

/** Node's SQLite behind the small interface VaultStore needs. */
function nodeSql(): Sql {
  const db = new DatabaseSync(':memory:');
  return {
    exec(query, ...values) {
      if (/^\s*CREATE TABLE/.test(query)) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const rows = db.prepare(query).all(...values) as Record<string, any>[];
      return { toArray: () => rows };
    },
  };
}

/** In production these calls cross into a Durable Object, so here they return promises too. */
export function memoryVault(): Vault {
  const store = new VaultStore(nodeSql());
  return new Proxy({} as Vault, {
    get: (_, method: keyof VaultStore) =>
      method in store ? async (...args: unknown[]) => (store[method] as (...a: unknown[]) => unknown)(...args) : undefined,
  });
}

export interface DemoEnvironment {
  env: Env;
  vault: Vault;
  procore: FakeProcore;
  services: Services;
  /** Jordan asks Claude and proposes. */
  jordan: Person;
  /** Morgan approves. */
  morgan: Person;
  /** How long the server chose to wait for Procore's rate limit. The demo doesn't really wait. */
  waits: number[];
}

export async function demoEnvironment(overrides: Partial<Env> = {}): Promise<DemoEnvironment> {
  const vault = memoryVault();
  const procore = new FakeProcore();
  const env = {
    OAUTH_KV: {} as KVNamespace,
    VAULT: { getByName: () => vault } as unknown as Env['VAULT'],
    ALLOWED_EMAILS: `${PEOPLE.jordan.login}, ${PEOPLE.morgan.login}`,
    APPROVER_EMAILS: PEOPLE.morgan.login,
    PROCORE_ENVIRONMENT: 'sandbox',
    PROCORE_COMPANY_ID: String(DEMO_COMPANY.id),
    PROCORE_PROJECT_IDS: '',
    CREATING_ENABLED: 'true',
    PROCORE_CLIENT_ID: 'not-used',
    PROCORE_CLIENT_SECRET: 'not-used',
    TOKEN_ENCRYPTION_KEY: randomToken(),
    ...overrides,
  } satisfies Env;
  const waits: number[] = [];
  const services = buildServices(env, vault, procore.fetch, async (ms) => void waits.push(ms));
  const base = { env, vault, procore };
  return { ...base, services, waits, jordan: await demoSignIn(base, 'jordan'), morgan: await demoSignIn(base, 'morgan') };
}

/** What happens after someone signs in on Procore's own page. */
export const demoSignIn = ({ env, vault, procore }: Pick<DemoEnvironment, 'env' | 'vault' | 'procore'>, who: 'jordan' | 'morgan') =>
  finishSignIn(env, vault, { code: who, redirectUri: 'http://localhost/login/callback' }, procore.fetch);
