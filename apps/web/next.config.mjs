import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const codespacesForwardingHost =
  process.env.CODESPACE_NAME && process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
    ? `${process.env.CODESPACE_NAME}-3000.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`
    : null;
const serverActionAllowedOrigins = [
  'localhost:3000',
  '127.0.0.1:3000',
  '0.0.0.0:3000',
  codespacesForwardingHost,
].filter(Boolean);

// Statiska säkerhetsheaders (CLAUDE.md § 10.3 A.8.9). Den dynamiska,
// nonce-baserade Content-Security-Policy sätts i middleware.ts (kräver
// per-request-nonce). HSTS ignoreras av browsers över HTTP, så det är
// ofarligt att alltid skicka den.
const securityHeaders = [
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload'
  },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    // `microphone=(self)` krävs för röstinmatningen i chatten (CLAUDE.md § 31):
    // getUserMedia blockeras annars av policyn, även på samma origin. Kameran
    // och övriga känsliga API:er är fortsatt helt avstängda (minsta behörighet,
    // ISO 27001 A.8.9) och inga tredjeparts-origins tillåts.
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(self), geolocation=(), browsing-topics=()'
  }
];

const nextConfig = {
  reactStrictMode: true,
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // Service workern får aldrig HTTP-cachas — annars kan en gammal worker
      // ligga kvar upp till 24 h efter en deploy (CLAUDE.md § 35).
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' }
        ]
      }
    ];
  },
  async redirects() {
    return [
      // Kompetensprofilen är en egen sida i sidmenyn sedan 2026-12 (CLAUDE.md § 29.7).
      { source: '/min-profil', destination: '/mina-kompetenser', permanent: true },
      // Startupkompassen är en egen sida sedan 2026-12 (CLAUDE.md § 72). Sparade
      // notiser, mejl med länk till ett lead, aktivitetsloggen och bokmärken
      // pekar på de gamla adresserna under /inflode (och ännu äldre /kompassen).
      { source: '/kompassen', destination: '/startupkompassen', permanent: true },
      { source: '/kompassen/:path*', destination: '/startupkompassen/:path*', permanent: true },
      { source: '/inflode/leads', destination: '/startupkompassen/leads', permanent: true },
      { source: '/inflode/leads/:path*', destination: '/startupkompassen/leads/:path*', permanent: true },
      { source: '/inflode/admin', destination: '/startupkompassen/admin', permanent: true },
      { source: '/inflode/admin/:path*', destination: '/startupkompassen/admin/:path*', permanent: true },
      { source: '/inflode/analysis', destination: '/startupkompassen/analysis', permanent: true },
      { source: '/inflode/chat', destination: '/startupkompassen/chat', permanent: true },
      { source: '/inflode/m/:path*', destination: '/startupkompassen/m/:path*', permanent: true },
      // Events och Community bor som flikar under Marknadsverktyg (2026-10).
      // Sparade notiser, aktivitetslogg och bokmärken pekar på de gamla adresserna.
      { source: '/events', destination: '/inflode/events', permanent: true },
      { source: '/events/:path*', destination: '/inflode/events/:path*', permanent: true },
      { source: '/community', destination: '/inflode/community', permanent: true },
      { source: '/community/:path*', destination: '/inflode/community/:path*', permanent: true }
    ];
  },
  // Produces a minimal runtime build at .next/standalone with only the
  // node_modules actually used. Cuts the runtime Docker image by ~10x.
  output: 'standalone',
  // For monorepo: tell Next.js the workspace root so file-tracing picks up
  // packages/shared and the right yarn.lock.
  outputFileTracingRoot: join(__dirname, '..', '..'),
  // Node-only server libraries that MUST NOT be webpack-bundled. pdfjs-dist
  // (PDF text extraction for chat/file uploads, replaces pdf-parse) probes for
  // optional native canvas at runtime; exceljs (XLSX generation) reads files
  // via dynamic require()/fs. When webpack bundles them into the standalone
  // server chunks their internal requires are rewritten and they throw at
  // runtime in production ("kunde inte ladda upp fil PDF"). Kept external they
  // are required natively and correctly file-traced into .next/standalone/node_modules.
  //
  // NOTE: the pure-JS doc libs (pdf-lib, pptxgenjs, docx) are deliberately NOT
  // listed — they bundle fine, and @vercel/nft traces docx's CJS entry
  // incompletely, so externalizing it would break the DOCX renderer.
  serverExternalPackages: [
    'pdfjs-dist',
    'exceljs',
  ],
  images: {
    // Bildoptimeraren (/_next/image) är avstängd (2026-09-30): med
    // `remotePatterns: hostname '**'` var den en oautentiserad bildproxy/
    // blind SSRF mot valfri https-host (sökvägen ligger utanför middleware:ns
    // matcher). Alla våra bilder är antingen lokala (/brand, /icons),
    // PB-filer via samma-origin-proxys eller data-URL-previews — ingen
    // behöver optimeraren. `unoptimized` gör att <Image> renderar en vanlig
    // <img> utan proxy-endpoint.
    unoptimized: true,
  },
  // Skip build-only packages from output file tracing. Without this,
  // @vercel/nft has to stat all of node_modules (including the @swc/core
  // compiler, webpack, tailwindcss etc.) which hangs the Docker build for
  // 18+ hours on Coolify. The '*' wildcard applies globally — none of these
  // build-tool packages are needed at runtime in the standalone output.
  // NOTE: Moved from experimental.outputFileTracingExcludes — Next.js 15
  // promoted this to a top-level option.
  // VIKTIGT: exkludera ENDAST @swc/core (build-kompilatorn), ALDRIG hela
  // @swc/** — @swc/helpers är en runtime-dep till next och dess output
  // kräver `@swc/helpers/_/_interop_require_default`. Tas helpers bort ur
  // standalone-bundlen kraschar servern direkt med MODULE_NOT_FOUND →
  // healthcheck unhealthy → Coolify rullar tillbaka.
  outputFileTracingExcludes: {
    '*': [
      'node_modules/@swc/core/**',
      'node_modules/@swc/core-*/**',
      'node_modules/@esbuild/**',
      'node_modules/webpack/**',
      'node_modules/eslint/**',
      'node_modules/@eslint/**',
      'node_modules/typescript/**',
      'node_modules/tailwindcss/**',
      'node_modules/@tailwindcss/**',
      'node_modules/postcss/**',
      'node_modules/autoprefixer/**',
      'node_modules/.cache/**',
    ],
  },
  experimental: {
    // Ensure all dependencies are traced correctly in monorepo with path aliases
    esmExternals: true,
    // Requests through middleware (our matcher covers every non-static route)
    // are cloned with a body cap of `middlewareClientMaxBodySize` (Next default
    // 10 MB). Server actions and route handlers read that CLONE, so any larger
    // upload — a 10 MB PDF becomes a ~13.4 MB base64 server-action argument —
    // is silently TRUNCATED before the handler runs, corrupting the payload and
    // producing a 500 ("kunde inte ladda upp fil PDF"). Raise it to match the
    // server-action limit below so chat attachments and the media/document/
    // agreement upload routes get the full body. (Files are still capped per
    // request in app code: 10 MB/chat-attachment, larger in the media routes.)
    middlewareClientMaxBodySize: '32mb',
    // Chat-bilagor (bilder base64-encoded + textfiler) — default 1 MB räcker inte
    serverActions: {
      bodySizeLimit: '32mb',
      // Local dev in Codespaces can proxy requests via *.app.github.dev while
      // the browser origin is localhost:3000, which otherwise triggers
      // "Invalid Server Actions request" host checks.
      allowedOrigins: serverActionAllowedOrigins,
    },
  },
  webpack: (config) => {
    // Make @-alias resolution explicit in all environments (including Docker/Coolify)
    config.resolve.alias = {
      ...(config.resolve.alias || {}),
      '@': join(__dirname, 'src'),
    };
    return config;
  },
};

export default nextConfig;
