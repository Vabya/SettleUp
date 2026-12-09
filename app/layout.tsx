import type { Metadata, Viewport } from 'next';
import { Analytics } from '@vercel/analytics/next';
import './globals.css';
import { PwaRegistrar } from '@/components/PwaRegistrar';

export const metadata: Metadata = {
  title: 'SettleUp: Group Bill Split',
  description:
    'Receipt reader and exact integer-paise bill splitter with live claim rooms, pre-order matching, offline capture, and UPI links.',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'SettleUp',
  },
};

export const viewport: Viewport = {
  themeColor: '#141413',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full bg-[#141413] text-[#F3EFE6] selection:bg-[#D97706] selection:text-[#141413]">
        <PwaRegistrar />
        {children}
        <Analytics />
      </body>
    </html>
  );
}
