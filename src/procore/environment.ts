/**
 * Procore's addresses, and the one company and the projects this server is limited to.
 * https://developers.procore.com/documentation/development-environments
 */
import type { Env } from '../env';
import { ProcoreError } from './errors';

export type ProcoreConfig = Pick<
  Env,
  | 'PROCORE_ENVIRONMENT'
  | 'PROCORE_COMPANY_ID'
  | 'PROCORE_PROJECT_IDS'
  | 'PROCORE_CLIENT_ID'
  | 'PROCORE_CLIENT_SECRET'
  | 'TOKEN_ENCRYPTION_KEY'
>;

export const HOSTS = {
  sandbox: {
    login: 'https://login-sandbox.procore.com',
    api: 'https://sandbox.procore.com',
    web: 'https://sandbox.procore.com',
  },
  production: {
    login: 'https://login.procore.com',
    api: 'https://api.procore.com',
    web: 'https://app.procore.com',
  },
} as const;

const badConfig = (message: string) => new ProcoreError('bad_config', message, true);
const isId = (value: string) => /^[1-9]\d{0,15}$/.test(value);

export function hosts(config: Pick<Env, 'PROCORE_ENVIRONMENT'>) {
  if (config.PROCORE_ENVIRONMENT !== 'sandbox' && config.PROCORE_ENVIRONMENT !== 'production') {
    throw badConfig('PROCORE_ENVIRONMENT must be sandbox or production');
  }
  return HOSTS[config.PROCORE_ENVIRONMENT];
}

export function companyId(config: Pick<Env, 'PROCORE_COMPANY_ID'>): string {
  const id = config.PROCORE_COMPANY_ID?.trim() ?? '';
  if (!isId(id)) throw badConfig('PROCORE_COMPANY_ID is not set to a company number');
  return id;
}

/** The allowed project ids, or null when there is no limit. A typo must not turn into "no limit". */
export function allowedProjects(config: Pick<Env, 'PROCORE_PROJECT_IDS'>): number[] | null {
  const entries = (config.PROCORE_PROJECT_IDS ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
  if (!entries.length) return null;
  if (!entries.every(isId)) throw badConfig('PROCORE_PROJECT_IDS must be project numbers separated by commas');
  return [...new Set(entries.map(Number))];
}

/** Which company a proposal or a person belongs to, e.g. "sandbox-1234". */
export const companyKey = (config: ProcoreConfig) => `${config.PROCORE_ENVIRONMENT}-${companyId(config)}`;

/** Links to open a record in Procore. https://developers.procore.com/documentation/side-panel-view-keys */
export const links = {
  rfi: (config: ProcoreConfig, projectId: number, id: number | string) => `${hosts(config).web}/${projectId}/project/rfi/show/${id}`,
  submittal: (config: ProcoreConfig, projectId: number, id: number) => `${hosts(config).web}/${projectId}/project/submittal_logs/${id}`,
  dailyLog: (config: ProcoreConfig, projectId: number) =>
    `${hosts(config).web}/webclients/host/companies/${companyId(config)}/projects/${projectId}/tools/dailylog/list`,
};
