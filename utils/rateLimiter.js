const rateLimit = require("express-rate-limit");
const { ipKeyGenerator } = require("express-rate-limit");

const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many login attempts. Please try again after 15 minutes.",
  },
  // Use the built-in helper to handle IPv6 safely
  keyGenerator: (req) => {
    return `${ipKeyGenerator(req)}_${req.body?.email || "unknown"}`;
  },
});

const adminSetupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many setup attempts. Please try again in an hour.",
  },
});

module.exports = { adminLoginLimiter, adminSetupLimiter };