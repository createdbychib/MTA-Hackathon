import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { cookies } from "next/headers";
import "./globals.css";
import { PrefsProvider } from "@/components/prefs/prefs-provider";
import { isUiLang, UI_LOCALE } from "@/lib/i18n/strings";
import { UI_LANG_COOKIE } from "@/lib/prefs/local";

export const metadata: Metadata = {
  title: {
    default: "MTA — Multilingual Trader Assistant",
    template: "%s · MTA",
  },
  description:
    "MTA helps Nigerian traders keep sales, expenses and customer debts by talking to Muyiwa, a voice-first business assistant for English, Nigerian English and Yoruba, with Pidgin, Igbo and Hausa in beta.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#ffffff",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // The interface language chosen on this device (non-sensitive cookie). Never used for access decisions.
  const raw = (await cookies()).get(UI_LANG_COOKIE)?.value;
  const uiLang = isUiLang(raw) ? raw : null;
  return (
    <html lang={UI_LOCALE[uiLang ?? "en"]} className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <PrefsProvider initialUiLanguage={uiLang}>{children}</PrefsProvider>
      </body>
    </html>
  );
}
