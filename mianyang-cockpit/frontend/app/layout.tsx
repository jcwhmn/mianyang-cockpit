import type { Metadata } from 'next';
import { AppRouterCacheProvider } from '@mui/material-nextjs/v15-appRouter';
import { Nav } from '@/components/Nav';

export const metadata: Metadata = { title: 'mianyang cockpit' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        <AppRouterCacheProvider options={{ key: 'mianyang' }}>
          <Nav />
          {children}
        </AppRouterCacheProvider>
      </body>
    </html>
  );
}