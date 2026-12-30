/** @type {import('next').NextConfig} */
export default {
  poweredByHeader: false,
  // Record forms carry their documents (PAN card, RC, insurance) in the same save.
  experimental: { serverActions: { bodySizeLimit: '5mb' } },
  serverExternalPackages: ['pg', 'exceljs', 'jszip'],
  // Old Phase 1 addresses keep working after the move to the revamp route map.
  async redirects() {
    return [
      { source: '/work', destination: '/approvals', permanent: false },
      { source: '/calendar', destination: '/time', permanent: false },
      { source: '/login', destination: '/sign-in', permanent: false },
      { source: '/employees/:path*', destination: '/admin/access/:path*', permanent: false },
      { source: '/settings', destination: '/admin/settings', permanent: false },
    ];
  },
};
