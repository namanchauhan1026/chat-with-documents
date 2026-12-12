import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'ViralLens | Chat with your documents',
  description: 'Ask questions about your documents and see where the answers come from.',
};

export const viewport: Viewport = {
  themeColor: '#f3f7fd',
  interactiveWidget: 'resizes-content',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
