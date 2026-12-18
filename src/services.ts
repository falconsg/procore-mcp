/** Wire the pieces together from the Worker's settings. */
import type { Env, Person } from './env';
import { defaultFetcher, type Fetcher } from './http';
import { ProcoreApi } from './procore/api';
import { ProcoreClient } from './procore/client';
import { companyKey } from './procore/environment';
import { ProposalService } from './proposals/service';
import type { Vault } from './vault/store';

export interface Services {
  vault: Vault;
  fetcher: Fetcher;
  procoreFor: (person: Person) => ProcoreClient;
  proposals: ProposalService;
}

export function buildServices(env: Env, vault: Vault, fetcher: Fetcher = defaultFetcher, sleep?: (ms: number) => Promise<void>): Services {
  const procoreFor = (person: Person) => new ProcoreClient(env, new ProcoreApi(env, vault, person, fetcher, sleep));
  const proposals = new ProposalService(procoreFor, vault, {
    company: companyKey(env),
    creatingEnabled: env.CREATING_ENABLED?.trim().toLowerCase() === 'true',
  });
  return { vault, fetcher, procoreFor, proposals };
}
