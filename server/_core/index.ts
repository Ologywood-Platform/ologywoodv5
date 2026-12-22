import "dotenv/config";
import express from "express";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";

import { appRouter } from "../routers";
import { createContext } from "./context";
import superjson from "superjson";
import { serveStatic, setupVite } from "./vite";
import sitemapRoutes from "../routes/sitemapRoutes";
import emailRoutes from "../routes/emailRoutes";
import eventRoutes from "../routes/events";
import releaseUploadRoutes from "../routes/releaseUpload";
import mediaUploadRoutes from "../routes/mediaUploads";
import releaseDownloadRoutes from "../routes/releaseDownload";
import releaseCheckoutRoutes from "../routes/releaseCheckout";
import bookingCheckoutRoutes from '../routes/bookingCheckout';
import contractPdfRoutes from '../routes/contractPdf';
import videoUploadRoutes from '../routes/videoUpload';
import bookFileRoutes from '../routes/bookFiles';
import { uploadOriginBoundary } from '../middleware/uploadAdmission';
import riderDocumentRoutes from '../routes/riderDocuments';
import calendarFeedRoutes from '../routes/calendarFeed';
import googleCalendarSyncRoutes from '../routes/googleCalendarSync';
import { createRateLimiter, RATE_LIMIT_CONFIGS, startRateLimitCleanup } from "../middleware/rateLimiter";
import { cacheManager } from "../middleware/cacheManager";
import { globalErrorHandler, notFoundHandler } from "../error-handler";
import { contactBodyLimit } from '../middleware/contactBodyLimit';
import { securityHeadersMiddleware } from "../middleware/securityHeaders";
import { installHttpsRedirect } from "../middleware/httpsRedirect";
import { ogTagMiddleware } from "../middleware/ogTags";
import ogImageProxyRouter from '../middleware/ogImageProxy';
import { registerStorageProxy } from "./storageProxy";
import ogPageRoutes from '../routes/ogPage';
import googleAuthRoutes from '../routes/googleAuth';
import spotifyAuthRoutes from '../routes/spotifyAuth';
import manusAuthRoutes from '../routes/manusAuth';
import { contractExpiryRemindersHandler } from '../routes/scheduledContractReminders';
import { premiereRemindersHandler } from '../routes/scheduledPremiereReminders';
import { creditExpirationHandler } from '../handlers/creditExpiration';
import { autoCompleteBookingsHandler } from '../handlers/autoCompleteBookings';
import { sessionRemindersHandler } from '../handlers/sessionReminders';
import { stripeCatalogHealthHandler } from '../handlers/stripeCatalogHealth';
import { assertProductionNodeRuntime, runtimeHealthHandler } from '../services/runtimeSecurityService';

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  assertProductionNodeRuntime();
  console.log('[Server] Starting Ologywood server...');
  const app = express();
  const server = createServer(app);

  // Enforce HTTPS in the actual runtime entrypoint before any route can serve
  // a browser response. Non-GET API requests are intentionally not redirected.
  installHttpsRedirect(app);
  
  // Start rate limit cleanup
  startRateLimitCleanup(60000);
  
  // Initialize cache manager
  cacheManager.init(60000); // Cleanup every 60 seconds
  
  // Security headers — OWASP recommended (CSP, HSTS, X-Frame-Options, etc.)
  app.use(securityHeadersMiddleware);

  // Redirect non-www to www for consistent social media sharing
  // Only apply to the custom domain (ologywood.com), NOT to Cloud Run, manus.space, or other internal domains
  app.use((req, res, next) => {
    if (
      process.env.NODE_ENV === 'production' &&
      req.hostname &&
      req.hostname === 'ologywood.com'
    ) {
      return res.redirect(301, `https://www.ologywood.com${req.originalUrl}`);
    }
    next();
  });

  // Trailing slash normalization: redirect /path/ to /path (except root /)
  // Prevents Google from indexing both /browse and /browse/ as separate pages
  app.use((req, res, next) => {
    // Skip API routes, static files, and root path
    if (req.path === '/' || req.path.startsWith('/api/') || req.path.startsWith('/trpc/') || req.path.includes('.')) {
      return next();
    }
    // If path has trailing slash, redirect to without
    if (req.path.length > 1 && req.path.endsWith('/')) {
      const query = req.url.slice(req.path.length);
      const cleanPath = req.path.replace(/\/+$/, '');
      return res.redirect(301, cleanPath + query);
    }
    next();
  });
  
  // Stripe webhook MUST be registered before express.json() for signature verification
  const { handleStripeWebhook } = await import('../webhooks/stripe');
  app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), handleStripeWebhook);

  // Reject untrusted cookie-authenticated upload writes before any body parser.
  // Admission also checks this independently before authentication or quotas.
  app.use(['/api/video', '/api/books'], uploadOriginBoundary);

  // Media bytes use bounded raw chunks; start metadata never enters the 50 MB JSON parser.
  app.use('/api/media-uploads', express.json({ limit: '16kb' }), mediaUploadRoutes);
  
  // Contact (including tRPC batches) must not reach the upload-sized parser.
  app.use('/api/trpc', contactBodyLimit);

  // Configure body parser with larger size limit for file uploads
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  
  // Add request logging middleware (optional - only if available)
  // app.use(requestLogger as any);
  
  
  // Health check endpoints (must be before rate limiting)
  // /health works in dev, /api/health works in production (CDN catches non-/api paths)
  app.get('/health', runtimeHealthHandler);
  app.get('/api/health', runtimeHealthHandler);

  // Sitemap and robots.txt routes (BEFORE Vite setup)
  app.use('/', sitemapRoutes);
  
  // Email routes (BEFORE Vite setup)
  app.use('/api/email', emailRoutes);
  
  // Event routes (BEFORE Vite setup)
  app.use('/', eventRoutes);
  
  // Release upload routes (BEFORE Vite setup)
  app.use('/api/release/upload', releaseUploadRoutes);
  
  // Release download routes (BEFORE Vite setup)
  app.use('/api/release/download', releaseDownloadRoutes);
  
  // Release checkout routes (BEFORE Vite setup)
  app.use('/api/release/checkout', releaseCheckoutRoutes);
  
  // Booking checkout routes (BEFORE Vite setup)
  app.use('/', bookingCheckoutRoutes);

  // Contract PDF download routes (BEFORE Vite setup)
  app.use('/api/contract', contractPdfRoutes);

  // Video upload routes (multipart, BEFORE Vite setup)
  app.use('/api/video', videoUploadRoutes);

  // Private eBook upload and purchase-authorized download routes
  app.use('/api/books', bookFileRoutes);

  // Authenticated, decrypted-on-server PDF rider downloads; never a public storage redirect.
  app.use('/api/rider-documents', riderDocumentRoutes);

  // Calendar feed routes (iCal subscription for artist bookings)
  app.use('/api/calendar', calendarFeedRoutes);
  app.use('/api/calendar-sync', googleCalendarSyncRoutes);

  // OG Image proxy - converts WebP/PNG profile photos to JPEG for social media crawlers
  // MUST be before Vite/static setup so it doesn't get caught by SPA fallback
  app.use('/api/og-image', ogImageProxyRouter);

  // Google OAuth routes (BEFORE Vite setup)
  app.use('/api/auth', googleAuthRoutes);

  // Spotify OAuth routes (BEFORE Vite setup)
  app.use('/api/auth', spotifyAuthRoutes);

  // Browser-bound platform initiation and fresh-code application session minting.
  app.use('/api', manusAuthRoutes);

  // OG Page endpoint - serves OG-rich HTML for social media crawlers
  // This is the primary OG solution for production since the Manus deployment
  // serves static index.html for non-API paths (CDN edge), so the Express
  // ogTagMiddleware never sees requests to /artist/25 etc.
  // Share links as: https://www.ologywood.com/api/og-page/artist/25
  // Regular users get redirected to the SPA page via JavaScript.
  app.use('/api/og-page', ogPageRoutes);
  
  registerStorageProxy(app);
  // Apply rate limiting to TRPC API
  app.use('/api/trpc', createRateLimiter(RATE_LIMIT_CONFIGS.api));
  
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // Apply rate limiting to public endpoints
  app.get('/api/artists', createRateLimiter(RATE_LIMIT_CONFIGS.public));
  app.get('/api/search', createRateLimiter(RATE_LIMIT_CONFIGS.public));
  
  // Scheduled task handlers (Heartbeat cron) - MUST be before Vite/static fallthrough
  app.post('/api/scheduled/contract-expiry-reminders', contractExpiryRemindersHandler);
  app.post('/api/scheduled/credit-expiration', creditExpirationHandler);
  app.post('/api/scheduled/auto-complete-bookings', autoCompleteBookingsHandler);
  app.post('/api/scheduled/session-reminders', sessionRemindersHandler);
  app.post('/api/scheduled/premiere-reminders', premiereRemindersHandler);
  app.post('/api/scheduled/stripe-catalog-health', stripeCatalogHealthHandler);

  // OG meta tags for social media crawlers - MUST be before Vite/static serving
  // This intercepts bot requests to /artist/:id, /venue/:id etc. and serves OG HTML
  // Works because these URLs are NOT under /api/ so robots.txt doesn't block them
  app.use(ogTagMiddleware());
  
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  // Global error handlers (must be registered LAST)
  app.use(notFoundHandler);
  app.use(globalErrorHandler);

  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  server.listen(port, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${port}/`);
    console.log('[Rate Limiter] Initialized with cleanup every 60 seconds');
    console.log('[Health Check] Available at /health');
  });
}

process.on('SIGTERM', () => {
  console.log('[Server] SIGTERM received, shutting down gracefully');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('[Server] SIGINT received, shutting down gracefully');
  process.exit(0);
});

startServer().catch((error) => {
  console.error('[Server Error]', error);
  process.exit(1);
});
