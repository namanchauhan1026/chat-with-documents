const apiOrigin = new URL(process.env.API_ORIGIN ?? 'http://127.0.0.1:4000').origin;

const nextConfig = {
  experimental: {
    // Leave room for multipart headers around a 25 MiB PDF.
    proxyClientMaxBodySize: '26mb',
  },
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${apiOrigin}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
