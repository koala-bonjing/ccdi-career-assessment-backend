// utils/authMiddleware.js
const jwt = require("jsonwebtoken");
const User = require("../models/User");

const JWT_SECRET = process.env.JWT_SECRET || "fallback_secret_for_development";

// ─────────────────────────────────────────────────────────────
// Token generators
// ─────────────────────────────────────────────────────────────

// Existing student token — unchanged so current sessions keep working
const generateToken = (userId, email) => {
  return jwt.sign(
    { userId, email },
    JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || "7d" }
  );
};

// New admin token — shorter expiry + admin claims
const generateAdminToken = (userId, email, role = "admin") => {
  return jwt.sign(
    { userId, email, isAdmin: true, role },
    JWT_SECRET,
    { expiresIn: "1h" }
  );
};

// Temp token issued after password check, before TOTP is verified
const generateTempAdminToken = (userId, email) => {
  return jwt.sign(
    { userId, email, isAdmin: false, role: "pending_admin" },
    JWT_SECRET,
    { expiresIn: "5m" }   // only lives long enough to submit the TOTP code
  );
};

const verifyToken = (token) => {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }
};

// ─────────────────────────────────────────────────────────────
// authMiddleware — unchanged behaviour, just cleaned up slightly
// ─────────────────────────────────────────────────────────────
const authMiddleware = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Access denied. No token provided.",
      });
    }

    const token = authHeader.split(" ")[1];

    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch (jwtError) {
      if (jwtError.name === "TokenExpiredError") {
        return res.status(401).json({
          success: false,
          message: "Token has expired. Please login again.",
        });
      }
      return res.status(401).json({
        success: false,
        message: "Invalid token. Please login again.",
      });
    }

    const user = await User.findById(decoded.userId).select("-password");

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "User not found. Token invalid.",
      });
    }

    if (!user.isVerified) {
      return res.status(401).json({
        success: false,
        message: "Please verify your email first.",
      });
    }

    req.user = {
      userId: user._id,
      email: user.email,
      fullName: user.fullName,
      isAdmin: user.isAdmin || false,
      role: user.role || "student",
    };

    next();
  } catch (error) {
    console.error("Auth middleware error:", error);
    return res.status(500).json({ success: false, message: "Authentication error" });
  }
};

// ─────────────────────────────────────────────────────────────
// optionalAuth — unchanged
// ─────────────────────────────────────────────────────────────
const optionalAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      req.user = null;
      return next();
    }

    const token = authHeader.split(" ")[1];

    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      const user = await User.findById(decoded.userId).select("-password");

      req.user = (user && user.isVerified)
        ? {
            userId: user._id,
            email: user.email,
            fullName: user.fullName,
            isAdmin: user.isAdmin || false,
            role: user.role || "student",
          }
        : null;
    } catch {
      req.user = null;
    }

    next();
  } catch {
    req.user = null;
    next();
  }
};

// ─────────────────────────────────────────────────────────────
// requireAdmin — upgraded: verifies DB state, not just JWT claim
// ─────────────────────────────────────────────────────────────
const requireAdmin = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Access denied. No token provided.",
      });
    }

    const token = authHeader.split(" ")[1];

    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch (jwtError) {
      if (jwtError.name === "TokenExpiredError") {
        return res.status(401).json({
          success: false,
          message: "Admin session expired. Please log in again.",
        });
      }
      return res.status(401).json({
        success: false,
        message: "Invalid token.",
      });
    }

    // Reject non-admin tokens before hitting the DB
    if (!decoded.isAdmin) {
      return res.status(403).json({
        success: false,
        message: "Admin access required.",
      });
    }

    // Re-verify isAdmin from DB — catches demoted/deleted admins
    // with still-valid tokens
    const user = await User.findById(decoded.userId).select(
      "-password -totpSecret"
    );

    if (!user || !user.isAdmin) {
      return res.status(403).json({
        success: false,
        message: "Admin access required.",
      });
    }

    if (user.isAdminLocked()) {
      const minutesLeft = Math.ceil(
        (user.adminLockedUntil - new Date()) / 60000
      );
      return res.status(423).json({
        success: false,
        message: `Account locked. Try again in ${minutesLeft} minute(s).`,
      });
    }

    req.user = {
      userId: user._id,
      email: user.email,
      fullName: user.fullName,
      isAdmin: true,
      role: user.role,
    };

    next();
  } catch (error) {
    console.error("requireAdmin error:", error);
    return res.status(500).json({ success: false, message: "Authentication error" });
  }
};

// ─────────────────────────────────────────────────────────────
// requireSuperAdmin — for future superadmin-only routes
// ─────────────────────────────────────────────────────────────
const requireSuperAdmin = async (req, res, next) => {
  await requireAdmin(req, res, async () => {
    if (req.user.role !== "superadmin") {
      return res.status(403).json({
        success: false,
        message: "Superadmin access required.",
      });
    }
    next();
  });
};

module.exports = {
  authMiddleware,
  optionalAuth,
  requireAdmin,
  requireSuperAdmin,
  generateToken,
  generateAdminToken,
  generateTempAdminToken,
  verifyToken,
  JWT_SECRET,
};