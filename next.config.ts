import type { NextConfig } from 'next';
import { validateStagingEnvironment } from './src/lib/server/stagingEnvironment';

const staging = validateStagingEnvironment(process.env);

const nextConfig: NextConfig = {
  // Self-contained server for the Cloud Run container image (NEXT_OUTPUT=standalone at build time). Other hosts are unaffected.
  ...(process.env.NEXT_OUTPUT === 'standalone' && { output: 'standalone' as const }),
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'"
              + (staging ? `; img-src 'self' data: blob:` : ''),
          },
          ...(staging ? [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] : []),
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      {
        source: '/admin/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
    ];
  },
};

export default nextConfig;
