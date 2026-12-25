/** @type {import('next').NextConfig} */
export default {
  poweredByHeader: false,
  serverExternalPackages: ['pg', 'exceljs', 'jszip'],
  // Old Phase 1 addresses keep working after the move to the revamp route map.
  async redirects() {
    return [
      { source: '/login', destination: '/sign-in', permanent: false },
      { source: '/employees/:path*', destination: '/admin/access/:path*', permanent: false },
      { source: '/settings', destination: '/admin/settings', permanent: false },
    ];
  },
};
