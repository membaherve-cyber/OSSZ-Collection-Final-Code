import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { VerifyOtpForm } from "@/components/verify-otp-form";

export const metadata = { title: "Verify your account" };
export const dynamic = "force-dynamic";

export default async function VerifyOtpPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const channel = typeof params.channel === "string" && params.channel === "whatsapp" ? "whatsapp" : "email";
  const target = typeof params.target === "string" ? params.target.trim() : "";
  const purpose = typeof params.purpose === "string" ? params.purpose : "register";
  const next = typeof params.next === "string" ? params.next : "/account";

  if (!target) redirect("/register");

  const prettyTarget =
    channel === "email"
      ? target
      : `+${target.replace(/[^\d]/g, "").slice(0, 4)} ${target.replace(/[^\d]/g, "").slice(4).replace(/(\d{2})(?=\d)/g, "$1 ").trim()}`;

  return (
    <div className="wrap max-w-md py-20">
      <p className="eyebrow">Almost there</p>
      <h1 className="display mt-2 text-4xl">Check your {channel === "email" ? "inbox" : "WhatsApp"}</h1>
      <p className="mt-3 text-sm text-ink-soft">
        We sent a 6-digit code to <span className="font-medium text-ink">{prettyTarget}</span>. Enter it
        below to activate your account.
      </p>
      <div className="mt-8">
        <VerifyOtpForm channel={channel} target={target} purpose={purpose} next={next} />
      </div>
    </div>
  );
}
