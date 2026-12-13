// ═══════════════════════════════════════════════════════════════
// HTTP hardening: security headers + cross-site request protection.
// ═══════════════════════════════════════════════════════════════

const BINANCE_WS = "wss://stream.binance.com:9443";

export function securityHeaders(env = process.env) {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    `connect-src 'self' ${BINANCE_WS}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
  return (req, res, next) => {
    res.setHeader("Content-Security-Policy", csp);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    if (req.path.startsWith("/api")) res.setHeader("Cache-Control", "no-store");
    next();
  };
}

// Blocks state-changing requests that come from another website (CSRF),
// on top of the SameSite=Strict session cookie.
// Requests with an Authorization header (bot scripts) don't use cookies, so they pass.
export function sameOriginGuard(allowedOrigins = []) {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    if (req.get("authorization")) return next();
    const origin = req.get("origin");
    const host = req.get("host");
    if (origin) {
      let originHost = null;
      try { originHost = new URL(origin).host; } catch {}
      if (originHost === host || allowed.has(origin)) return next();
      return res.status(403).json({ error: "Cross-site request blocked" });
    }
    const site = req.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") return res.status(403).json({ error: "Cross-site request blocked" });
    // Browsers always send Origin on cross-site POSTs, so no Origin means a same-site
    // browser request or a non-browser client — neither can ride a victim's cookie.
    next();
  };
}
