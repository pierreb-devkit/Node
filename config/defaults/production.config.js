const config = {
  app: {
    title: 'Devkit Node - Production Environment',
  },
  // Secure-by-default: keep the unauthenticated API docs surface off in production.
  // The runtime gate in lib/services/express.js (isProd) already prevents mounting
  // docs in any non-dev env; this flag makes the intent explicit at the config layer.
  openapi: {
    enable: false,
  },
  api: {
    host: '0.0.0.0',
    port: 4200,
  },
  db: {
    uri: 'mongodb://127.0.0.1:27017/DevkitNode',
    debug: false,
  },
  trust: {
    proxy: 1, // single reverse proxy hop (Traefik, Nginx) — ensures req.ip uses X-Forwarded-For
  },
  secure: {
    ssl: false,
    privateKey: './config/sslcerts/key.pem',
    certificate: './config/sslcerts/cert.pem',
  },
  cookie: {
    secure: true, // HTTPS only in prod
    sameSite: 'strict',
  },
  rateLimit: {
    auth: {
      windowMs: 15 * 60 * 1000,
      max: 10, // stricter in prod
      message: { message: 'Too many requests, please try again later.' },
      standardHeaders: true,
      legacyHeaders: false,
    },
    api: {
      windowMs: 15 * 60 * 1000,
      max: 100,
      message: { message: 'Too many requests, please try again later.' },
      standardHeaders: true,
      legacyHeaders: false,
    },
    // Public, unauthenticated route that fans out to Stripe on cache miss.
    // Tighter window than `api` to harden against Stripe-API-quota DoS.
    billingPlans: {
      windowMs: 60 * 1000,
      max: 30,
      message: { message: 'Too many requests, please try again later.' },
      standardHeaders: true,
      legacyHeaders: false,
    },
    // Public, unauthenticated image route that runs the full sharp pipeline on
    // every request. Stricter prod cap to harden against CPU-exhaustion DoS.
    publicImage: {
      windowMs: 60 * 1000,
      max: 60,
      message: { message: 'Too many requests, please try again later.' },
      standardHeaders: true,
      legacyHeaders: false,
    },
    // Authenticated POST /api/invitations. Stricter prod cap to harden against
    // mass-invite abuse once `invitations.userFacing` widens create beyond admins
    // (see invitations.development.config.js for the base-layer profile).
    invitationsCreate: {
      windowMs: 15 * 60 * 1000,
      max: 20,
      message: { message: 'Too many requests, please try again later.' },
      standardHeaders: true,
      legacyHeaders: false,
    },
    // Organization invite create + resend + link (#4355): own bucket, same prod cap, so team
    // invites never consume the platform `invitationsCreate` one.
    organizationInvitationsCreate: {
      windowMs: 15 * 60 * 1000,
      max: 20,
      message: { message: 'Too many requests, please try again later.' },
      standardHeaders: true,
      legacyHeaders: false,
    },
    // Public POST /api/users/unsubscribe/:token (#4162, RFC 8058 one-click).
    // Unlike the profiles above, this is NOT tightened for prod — prod is exactly
    // where mail providers' shared egress IPs send these POSTs from, so the cap
    // stays generous (120/min/IP) rather than inheriting `auth`'s 10/15min, which
    // would lock out genuine recipients after a handful of sends from one provider.
    unsubscribe: {
      windowMs: 60 * 1000,
      max: 120,
      message: { message: 'Too many requests, please try again later.' },
      standardHeaders: true,
      legacyHeaders: false,
    },
  },
  log: {
    format: 'custom',
    pattern:
      ':requestId :id :email :remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent"', // only for custom format
    json: true,
    level: 'info',
  },
};

export default config;
