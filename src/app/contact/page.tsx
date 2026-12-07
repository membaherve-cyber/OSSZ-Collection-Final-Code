import type { Metadata } from "next";
import { getSettings } from "@/lib/store";
import { ContactForm } from "@/components/contact-form";
import { getLocale } from "@/lib/locale-server";
import { t } from "@/lib/i18n-pages";
import { waLink } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Contact & store" };

export default async function ContactPage() {
  const [settings, locale] = await Promise.all([getSettings(), getLocale()]);
  return (
    <div className="wrap grid gap-12 py-14 md:grid-cols-2">
      <div>
        <p className="eyebrow">{t(locale, "contact.eyebrow")}</p>
        <h1 className="display mt-2 text-4xl md:text-5xl">{t(locale, "contact.title")}</h1>
        <p className="mt-4 text-sm leading-relaxed text-ink-soft">
          {t(locale, "contact.intro")}
        </p>
        <dl className="mt-8 space-y-5 text-sm">
          <div><dt className="eyebrow">{t(locale, "contact.boutique")}</dt><dd className="mt-1 text-ink-soft">{settings.store_address}</dd></div>
          <div><dt className="eyebrow">{t(locale, "contact.hours")}</dt><dd className="mt-1 text-ink-soft">{settings.business_hours}</dd></div>
          <div><dt className="eyebrow">{t(locale, "contact.email")}</dt><dd className="mt-1 text-ink-soft">{settings.contact_email}</dd></div>
          <div><dt className="eyebrow">{t(locale, "contact.wa")}</dt><dd className="mt-1 text-ink-soft">{settings.whatsapp_number}</dd></div>
          <div>
            <dt className="eyebrow">{locale === "fr" ? "Réseaux sociaux" : "Follow us"}</dt>
            <dd className="mt-2 flex flex-wrap items-center gap-5 text-ink-soft">
              <a
                href="https://www.facebook.com/osszcollection"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 hover:text-ink link-underline"
              >
                <svg className="h-4 w-4 shrink-0" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>
                <span>Facebook</span>
              </a>
              <a
                href="https://www.instagram.com/theossz__"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 hover:text-ink link-underline"
              >
                <svg className="h-4 w-4 shrink-0" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z"/></svg>
                <span>Instagram</span>
              </a>
              <a
                href="https://www.tiktok.com/@mrossz"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 hover:text-ink link-underline"
              >
                <svg className="h-4 w-4 shrink-0" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1-.1z"/></svg>
                <span>TikTok</span>
              </a>
            </dd>
          </div>
        </dl>
        <a
          className="btn btn-primary mt-8"
          target="_blank"
          rel="noreferrer"
          href={waLink(settings.whatsapp_number, "Hello OSSZ Collections, I would like some assistance please.")}
        >
          {t(locale, "contact.waCta")}
        </a>
      </div>
      <ContactForm />
    </div>
  );
}
