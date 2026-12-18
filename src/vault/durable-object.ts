import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../env';
import { type Vault, VaultStore } from './store';

type Args<K extends keyof VaultStore> = Parameters<VaultStore[K]>;

/** One instance holds everything. Each method hands over to VaultStore. */
export class ProcoreVault extends DurableObject<Env> {
  private readonly store: VaultStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new VaultStore(ctx.storage.sql as never);
  }

  signIn(...a: Args<'signIn'>) { return this.store.signIn(...a); }
  saveSignIn(...a: Args<'saveSignIn'>) { return this.store.saveSignIn(...a); }
  beginRefresh(...a: Args<'beginRefresh'>) { return this.store.beginRefresh(...a); }
  finishRefresh(...a: Args<'finishRefresh'>) { return this.store.finishRefresh(...a); }
  forgetSignIn(...a: Args<'forgetSignIn'>) { return this.store.forgetSignIn(...a); }
  pause(...a: Args<'pause'>) { return this.store.pause(...a); }
  pausedUntil(...a: Args<'pausedUntil'>) { return this.store.pausedUntil(...a); }
  createSession(...a: Args<'createSession'>) { return this.store.createSession(...a); }
  session(...a: Args<'session'>) { return this.store.session(...a); }
  endSession(...a: Args<'endSession'>) { return this.store.endSession(...a); }
  propose(...a: Args<'propose'>) { return this.store.propose(...a); }
  proposal(...a: Args<'proposal'>) { return this.store.proposal(...a); }
  proposals(...a: Args<'proposals'>) { return this.store.proposals(...a); }
  createdTwin(...a: Args<'createdTwin'>) { return this.store.createdTwin(...a); }
  setApproverDuplicates(...a: Args<'setApproverDuplicates'>) { return this.store.setApproverDuplicates(...a); }
  reject(...a: Args<'reject'>) { return this.store.reject(...a); }
  claim(...a: Args<'claim'>) { return this.store.claim(...a); }
  finish(...a: Args<'finish'>) { return this.store.finish(...a); }
  resolve(...a: Args<'resolve'>) { return this.store.resolve(...a); }
  addAudit(...a: Args<'addAudit'>) { return this.store.addAudit(...a); }
  audit(...a: Args<'audit'>) { return this.store.audit(...a); }
}

export const vaultFor = (env: Env): Vault => env.VAULT.getByName('main') as unknown as Vault;
