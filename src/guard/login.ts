// One snapshot per decision. No field reference or permission survives a browser action.
export type LoginStage = 'start' | 'linked' | 'paired' | 'userTyped' | 'userSent' | 'passwordTyped' | 'sent';

export interface LoginView {
  challenge: boolean;
  rejected: boolean;
  bound: boolean;
  destinationBound: boolean;
  link: boolean;
  username: boolean;
  userAvailable: boolean;
  password: boolean;
  sameField: boolean;
}

type LoginDecision =
  | { action: 'follow' | 'fillUser' | 'fillPassword' | 'submitUser' | 'submitPassword'; next: LoginStage }
  | { action: 'verify' | 'refused' | 'unbound' | 'unsafeDestination' | 'missingUser' | 'missingForm' | 'changed' | 'stillShowing' | 'submitted' };

export function decideLogin(stage: LoginStage, v: LoginView): LoginDecision {
  if (v.challenge) return { action: 'verify' };
  if (v.rejected) return { action: 'refused' };
  // An identity provider may return to a different site. No more typing there.
  if (stage === 'sent') return { action: v.password ? 'stillShowing' : 'submitted' };
  if (stage === 'start' && !v.password && !v.username && v.link) return { action: 'follow', next: 'linked' };
  if (!v.bound) return { action: 'unbound' };
  if (!v.destinationBound) return { action: 'unsafeDestination' };
  if (stage === 'passwordTyped') {
    return v.password && v.sameField ? { action: 'submitPassword', next: 'sent' } : { action: 'changed' };
  }
  if (stage === 'start' || stage === 'linked') {
    if (v.username && v.userAvailable) return { action: 'fillUser', next: v.password ? 'paired' : 'userTyped' };
    if (!v.password) return { action: v.username ? 'missingUser' : 'missingForm' };
  }
  if (v.password) return { action: 'fillPassword', next: 'passwordTyped' };
  if (stage === 'userTyped' && v.username && v.sameField) return { action: 'submitUser', next: 'userSent' };
  return { action: 'changed' };
}
