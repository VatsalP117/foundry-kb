/**
 * First-week milestones behind the "Getting started" checklist on Today.
 * Stored per machine in localStorage: they describe what *this person* has
 * done in the app, not vault content (a fresh vault ships with samples).
 */
export type Milestone = 'saved' | 'noted' | 'reviewed' | 'captured';

const KEY = (m: Milestone): string => `foundry.milestone.${m}`;
const DISMISS_KEY = 'foundry.onboarding.dismissed';
const listeners = new Set<() => void>();

export function hasMilestone(m: Milestone): boolean {
  return localStorage.getItem(KEY(m)) !== null;
}

export function markMilestone(m: Milestone): void {
  if (hasMilestone(m)) return;
  localStorage.setItem(KEY(m), new Date().toISOString());
  for (const l of listeners) l();
}

export function onboardingDismissed(): boolean {
  return localStorage.getItem(DISMISS_KEY) === '1';
}

export function dismissOnboarding(): void {
  localStorage.setItem(DISMISS_KEY, '1');
  for (const l of listeners) l();
}

export function subscribeMilestones(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
