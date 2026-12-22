import type { OnboardingState } from "./hooks/useOnboardingState";

type SetupStateFields = Pick<OnboardingState, "enabled" | "needsOnboarding" | "completedAt" | "workspace">;

/**
 * True when the wizard has nothing to show this account: setup was completed,
 * or the account already belongs to a workspace and needs no onboarding.
 */
export function alreadySetUp(state: SetupStateFields): boolean {
  if (state.enabled === false) return false;
  if (state.workspace) return !state.needsOnboarding || Boolean(state.completedAt);
  // No onboarding workspace: the server only reports `needsOnboarding: false`
  // without a completion when the account already has a membership. A
  // completed setup with no workspace keeps the wizard, so it can make one.
  return !state.needsOnboarding && !state.completedAt;
}
