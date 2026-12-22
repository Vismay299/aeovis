export const dynamic = "force-dynamic";
export const metadata = { title: "Create account | Perceev" };

import AuthLayout from "@/components/portal/AuthLayout";
import { isFeatureEnabled } from "@/server/features/flags";
import { buildOnboardingPath, firstParam } from "@/shared/auth-redirect";
import { SignUpForm } from "@/components/auth/SignUpForm";

export default async function CustomerSignupPage({ searchParams }) {
  const params = await searchParams;
  const onboardingPath = buildOnboardingPath({
    domain: firstParam(params?.domain),
    scan: firstParam(params?.scan),
    redirect: firstParam(params?.next),
  });

  const googleEnabled = await isFeatureEnabled("google_sign_in");
  const turnstileSiteKey = process.env["NEXT_PUBLIC_TURNSTILE_SITE_KEY"] ?? "";

  return (
    <AuthLayout title="Create your account" titleId="signup-title">
      <SignUpForm
        googleEnabled={googleEnabled}
        turnstileSiteKey={turnstileSiteKey}
        onboardingPath={onboardingPath}
        next={firstParam(params?.next)}
      />
    </AuthLayout>
  );
}
