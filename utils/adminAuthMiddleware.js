// utils/adminAuthMiddleware.js
const jwt = require("jsonwebtoken");
const Admin = require("../models/Admin");

const JWT_SECRET = process.env.ADMIN_JWT_SECRET || "fallback_secret_for_development";

// ─────────────────────────────────────────────────────────────
// Token generators
// ─────────────────────────────────────────────────────────────

const generateAdminToken = (userId, email, role = "admin") => {
  return jwt.sign({ userId, email, isAdmin: true, role }, JWT_SECRET, {
    expiresIn: "1h",
  });
};

const generateTempAdminToken = (userId, email) => {
  return jwt.sign(
    { userId, email, isAdmin: false, role: "pending_admin" },
    JWT_SECRET,
    { expiresIn: "5m" },
  );
};

// ─────────────────────────────────────────────────────────────
// requireAdmin — verifies JWT claim AND re-checks DB
// Use this on all /api/admin/* routes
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

    // Re-verify from DB — catches demoted/deleted/disabled admins with still-valid tokens
    const user = await Admin.findById(decoded.userId).select(
      "-password -totpSecret",
    );

    // DEBUG — remove after fixing
    console.log("decoded:", decoded);
    console.log("user found:", user);
    console.log("user.role:", user?.role);
    console.log("user.isActive:", user?.isActive);

    if (
      !user ||
      !user.isActive ||
      !["admin", "superadmin"].includes(user.role)
    ) {
      return res.status(403).json({
        success: false,
        message: "Admin access required.",
      });
    }

    // Check account lockout
    if (user.isLocked()) {
      const minutesLeft = Math.ceil((user.lockedUntil - new Date()) / 60000);
      return res.status(423).json({
        success: false,
        message: `Account locked. Try again in ${minutesLeft} minute(s).`,
      });
    }

    req.admin = {
      userId: user._id,
      email: user.email,
      fullName: user.fullName,
      isAdmin: true,
      role: user.role,
    };

    next();
  } catch (error) {
    console.error("requireAdmin error:", error);
    return res.status(500).json({
      success: false,
      message: "Authentication error.",
    });
  }
};

// ─────────────────────────────────────────────────────────────
// requireSuperAdmin — for superadmin-only routes
// Runs requireAdmin first, then checks role
// ─────────────────────────────────────────────────────────────
const requireSuperAdmin = async (req, res, next) => {
  await requireAdmin(req, res, () => {
    if (req.admin.role !== "superadmin") {
      return res.status(403).json({
        success: false,
        message: "Superadmin access required.",
      });
    }
    next();
  });
};

module.exports = {
  requireAdmin,
  requireSuperAdmin,
  generateAdminToken,
  generateTempAdminToken,
};
