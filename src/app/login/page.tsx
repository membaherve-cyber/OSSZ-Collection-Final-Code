import type { Metadata } from "next";
import { LoginForm } from "@/components/auth-forms";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in" };

const GOOGLE_OAUTH_ERRORS: Record<string, string> = {
  "Google sign-in was cancelled.": "Google sign-in was cancelled.",
  "Google sign-in failed (missing parameters).": "Google sign-in failed — please try again.",
  "Google sign-in expired. Please try again.": "That Google sign-in attempt expired. Please try again.",
  "Google rejected the sign-in. Please try again.": "Google rejected the sign-in. Please try again.",
  "Google did not return an identity token.": "Google did not return an identity token. Please try again.",
  "Could not verify your Google identity.": "We could not verify your Google identity. Please try again.",
  "Your Google account must have a verified email address.": "Your Google account must have a verified email address.",
  "Could not create your account. Please try again.": "Could not create your account. Please try again.",
  "Could not reach Google. Please check your connection and try again.": "Could not reach Google. Check your connection and try again.",
  "Google sign-in is not configured.": "Google sign-in is not enabled on this server yet.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = typeof params.next === "string" ? params.next : "";
  const rawError = typeof params.error === "string" ? params.error : "";
  const initialError = rawError ? GOOGLE_OAUTH_ERRORS[rawError] ?? rawError.slice(0, 200) : "";
  const googleConfigured = Boolean(
    (process.env.GOOGLE_CLIENT_ID ?? "").trim() && (process.env.GOOGLE_CLIENT_SECRET ?? "").trim(),
  );
  return (
    <div className="wrap max-w-md py-20">
      <p className="eyebrow">Welcome back</p>
      <h1 className="display mt-2 text-4xl">Sign in</h1>
      <p className="mt-3 text-sm text-ink-soft">
        An account keeps your addresses, order history and wishlist to hand. You may always check
        out as a guest instead.
      </p>
      <div className="mt-8">
        <LoginForm next={next} googleConfigured={googleConfigured} initialError={initialError} />
      </div>
      <div className="mt-6 rounded-sm border border-line bg-accent-soft/40 p-4 text-xs text-ink-soft">
        <p className="font-medium">Back office</p>
        <p className="mt-1">admin / admin · full access</p>
        <p>manager / manager · full access (owner &amp; manager)</p>
        <p>staff / staff · orders, stock, appointments</p>
        <p className="mt-3 font-medium">Other demonstration accounts (password: ossz2026)</p>
        <p className="mt-1">studio@osszcollections.cm · content uploader</p>
        <p>client@example.com · customer</p>
      </div>
    </div>
  );
}
