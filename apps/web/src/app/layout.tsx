import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'OTP Mail & SMS Cloud — Self-Hosted MTA & SMPP Control Plane',
  description:
    'Transactional OTP delivery platform powered by Firebase Auth, Cloud Firestore, BullMQ workers, KumoMTA/Postfix Email MTA, and SMPP v3.4 SMS Gateway.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
