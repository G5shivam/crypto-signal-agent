// ═══════════════════════════════════════════════════════════════
// Minimal in-memory rate limiter (fixed window per client IP).
// Good for a single server instance; use a shared store (e.g. Redis)
// if you ever run more than one copy behind the load balancer.
// ═══════════════════════════════════════════════════════════════

export function rateLimit({ windowMs, max, message = "Too many requests, please slow down." }) {
  const hits = new Map(); // ip -> { count, resetAt }

  // Periodically drop expired entries so memory stays bounded
  setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of hits) if (entry.resetAt <= now) hits.delete(ip);
  }, windowMs).unref();

  return (req, res, next) => {
    const now = Date.now();
    const ip = req.ip || "unknown";
    let entry = hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }
    entry.count++;
    res.setHeader("RateLimit-Limit", max);
    res.setHeader("RateLimit-Remaining", Math.max(0, max - entry.count));
    if (entry.count > max) {
      res.setHeader("Retry-After", Math.ceil((entry.resetAt - now) / 1000));
      return res.status(429).json({ error: message });
    }
    next();
  };
}
