import { Figtree } from "next/font/google";
import "./globals.css";
import { AuthProvider } from "@/components/AuthProvider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";

const sans = Figtree({
  subsets: ["latin"],
  variable: "--font-sans-loaded",
  display: "swap",
});

export const metadata = {
  title: { template: "%s — WhatsApp Agent", default: "WhatsApp Agent" },
  applicationName: "WhatsApp Agent",
  appleWebApp: { capable: true, title: "Agent", statusBarStyle: "default" },
  icons: { apple: "/icons/apple-180.png" },
  description: "Answer every customer on WhatsApp and Instagram from one inbox, with an AI that hands over to you.",
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#f7f7f8",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className={sans.variable}>
      <body>
        <AuthProvider>
          <TooltipProvider delayDuration={200}>{children}</TooltipProvider>
          <Toaster position="top-right" />
        </AuthProvider>
      </body>
    </html>
  );
}
