// utils/rateLimiters.js
const rateLimit = require("express-rate-limit");

// Strict limiter for admin login — 5 attempts per 15 min per IP
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many login attempts. Please try again after 15 minutes.",
  },
  // Custom key: IP + email combo so one bad actor can't lock out all admins
  keyGenerator: (req) => {
    return `${req.ip}_${req.body?.email || "unknown"}`;
  },
});

// Looser limiter for TOTP setup endpoint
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