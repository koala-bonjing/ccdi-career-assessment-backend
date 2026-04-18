// routes/admin.auth.js
const express = require("express");
const router = express.Router();
const speakeasy = require("speakeasy");
const qrcode = require("qrcode");
const User = require("../models/User");
const AuditLog = require("../models/AuditLogs");
const { generateToken, requireAdmin } = require("../utils/authMiddleware");
const {
  adminLoginLimiter,
  adminSetupLimiter,
} = require("../utils/rateLimiters");

// ── Helper ─────────────────────────────────────────────────────
const logAudit = async (adminId, adminEmail, action, req, extra = {}) => {
  try {
    await AuditLog.create({
      adminId,
      adminEmail,
      action,
      ip: req.ip,
      userAgent: req.headers["user-agent"],
      ...extra,
    });
  } catch (err) {
    console.error("Audit log failed:", err);
  }
};

// ─────────────────────────────────────────────────────────────
// POST /api/admin/auth/login
// Step 1: email + password → returns tempToken if TOTP enabled,
//         or full admin JWT if TOTP not yet set up
// ─────────────────────────────────────────────────────────────
router.post("/login", adminLoginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res
        .status(400)
        .json({ message: "Email and password are required" });
    }

    // Find user — explicitly select totpSecret since it's select:false
    const user = await User.findOne({ email: email.toLowerCase() }).select(
      "+totpSecret",
    );

    // Generic message — don't reveal whether email exists
    const invalidMsg = "Invalid credentials";

    if (!user || !user.isAdmin) {
      return res.status(401).json({ success: false, message: invalidMsg });
    }

    // Check lockout
    if (user.isAdminLocked()) {
      const minutesLeft = Math.ceil(
        (user.adminLockedUntil - new Date()) / 60000,
      );
      return res.status(423).json({
        success: false,
        message: `Account locked. Try again in ${minutesLeft} minute(s).`,
      });
    }

    // Verify password
    const passwordOk = await user.correctPassword(password, user.password);
    if (!passwordOk) {
      await user.recordFailedAdminLogin();
      await logAudit(user._id, user.email, "ADMIN_LOGIN_FAILED", req, {
        meta: { reason: "wrong_password" },
      });
      return res.status(401).json({ success: false, message: invalidMsg });
    }

    // ── TOTP is set up → require the 6-digit code ──
    if (user.totpEnabled) {
      // Issue a short-lived temp token — only good for the TOTP verify step
      const tempToken = generateToken(
        user._id,
        user.email,
        false,
        "pending_admin",
      );

      return res.status(200).json({
        success: true,
        requiresTOTP: true,
        tempToken,
        message: "Enter your authenticator code to continue",
      });
    }

    // ── TOTP not yet set up → log in and prompt setup ──
    await user.recordSuccessfulAdminLogin();
    const token = generateToken(user._id, user.email, true, user.role);

    await logAudit(user._id, user.email, "ADMIN_LOGIN_SUCCESS", req, {
      meta: { totpEnabled: false },
    });

    return res.status(200).json({
      success: true,
      requiresTOTP: false,
      totpSetupRequired: true, // front-end should redirect to TOTP setup
      token,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        lastAdminLogin: user.lastAdminLogin,
      },
      message: "⚠️ Login successful. Please set up 2FA to secure your account.",
    });
  } catch (error) {
    console.error("Admin login error:", error);
    res
      .status(500)
      .json({ success: false, message: "Server error during login" });
  }
});

// ─────────────────────────────────────────────────────────────
// POST /api/admin/auth/verify-totp
// Step 2: Submit the 6-digit TOTP code using the tempToken
// ─────────────────────────────────────────────────────────────
router.post("/verify-totp", async (req, res) => {
  try {
    const { tempToken, totpCode } = req.body;

    if (!tempToken || !totpCode) {
      return res
        .status(400)
        .json({ message: "Token and TOTP code are required" });
    }

    // Verify the temp token
    let decoded;
    try {
      decoded = require("jsonwebtoken").verify(
        tempToken,
        process.env.JWT_SECRET,
      );
    } catch {
      return res
        .status(401)
        .json({ success: false, message: "Invalid or expired session" });
    }

    const user = await User.findById(decoded.id).select("+totpSecret");

    if (!user || !user.isAdmin || !user.totpEnabled || !user.totpSecret) {
      return res
        .status(401)
        .json({ success: false, message: "Invalid session" });
    }

    // Verify the TOTP code
    const isValid = speakeasy.totp.verify({
      secret: user.totpSecret,
      encoding: "base32",
      token: totpCode.replace(/\s/g, ""),
      window: 1,
    });

    if (!isValid) {
      await user.recordFailedAdminLogin();
      await logAudit(user._id, user.email, "ADMIN_LOGIN_FAILED", req, {
        meta: { reason: "wrong_totp" },
      });
      return res
        .status(401)
        .json({ success: false, message: "Invalid authenticator code" });
    }

    // All checks passed — issue the real admin JWT
    await user.recordSuccessfulAdminLogin();
    const token = generateToken(user._id, user.email, true, user.role);

    await logAudit(user._id, user.email, "ADMIN_LOGIN_SUCCESS", req, {
      meta: { totpEnabled: true },
    });

    res.status(200).json({
      success: true,
      token,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        lastAdminLogin: user.lastAdminLogin,
      },
      message: "✅ Login successful",
    });
  } catch (error) {
    console.error("TOTP verify error:", error);
    res
      .status(500)
      .json({ success: false, message: "Server error during verification" });
  }
});

// ─────────────────────────────────────────────────────────────
// POST /api/admin/auth/setup-totp
// Generate TOTP secret + QR code for first-time setup
// Protected: requires valid admin JWT (without TOTP check — they
// haven't set it up yet)
// ─────────────────────────────────────────────────────────────
router.post(
  "/setup-totp",
  adminSetupLimiter,
  requireAdmin,
  async (req, res) => {
    try {
      const user = await User.findById(req.user._id).select("+totpSecret");

      if (user.totpEnabled) {
        return res.status(400).json({
          success: false,
          message: "2FA is already enabled on this account",
        });
      }

      // Generate a new TOTP secret
      const secretObj = speakeasy.generateSecret({
        name: `CCDI Sorsogon Admin (${user.email})`,
        length: 20,
      });
      const secret = secretObj.base32;
      const otpAuthUrl = secretObj.otpauth_url;
      // Temporarily store secret (not enabled yet until confirmed)
      user.totpSecret = secret;
      await user.save();

      // Generate QR code as base64 data URL
      const qrCodeDataUrl = await qrcode.toDataURL(otpAuthUrl);

      await logAudit(user._id, user.email, "TOTP_SETUP", req);

      res.status(200).json({
        success: true,
        qrCode: qrCodeDataUrl, // render this as <img src={qrCode} />
        secret, // show as manual entry fallback
        message:
          "Scan the QR code with Google Authenticator or Authy, then confirm with your first code",
      });
    } catch (error) {
      console.error("TOTP setup error:", error);
      res
        .status(500)
        .json({ success: false, message: "Server error during TOTP setup" });
    }
  },
);

// ─────────────────────────────────────────────────────────────
// POST /api/admin/auth/confirm-totp
// Confirm the first TOTP code to activate 2FA
// ─────────────────────────────────────────────────────────────
router.post("/confirm-totp", requireAdmin, async (req, res) => {
  try {
    const { totpCode } = req.body;

    if (!totpCode) {
      return res.status(400).json({ message: "TOTP code is required" });
    }

    const user = await User.findById(req.user._id).select("+totpSecret");

    if (!user.totpSecret) {
      return res.status(400).json({
        success: false,
        message: "Please call /setup-totp first",
      });
    }

    if (user.totpEnabled) {
      return res.status(400).json({
        success: false,
        message: "2FA is already enabled",
      });
    }

    const isValid = speakeasy.totp.verify({
      secret: user.totpSecret,
      encoding: "base32",
      token: totpCode.replace(/\s/g, ""),
      window: 1, // allows 1 step tolerance for clock drift
    });

    if (!isValid) {
      return res.status(401).json({
        success: false,
        message:
          "Invalid code — make sure your device clock is synced and try again",
      });
    }

    // Activate TOTP
    user.totpEnabled = true;
    await user.save();

    await logAudit(user._id, user.email, "TOTP_VERIFIED", req);

    res.status(200).json({
      success: true,
      message:
        "✅ 2FA enabled successfully. It will be required on your next login.",
    });
  } catch (error) {
    console.error("TOTP confirm error:", error);
    res.status(500).json({
      success: false,
      message: "Server error during TOTP confirmation",
    });
  }
});

// ─────────────────────────────────────────────────────────────
// POST /api/admin/auth/logout
// ─────────────────────────────────────────────────────────────
router.post("/logout", requireAdmin, async (req, res) => {
  try {
    await logAudit(req.user._id, req.user.email, "ADMIN_LOGOUT", req);
    res.status(200).json({ success: true, message: "Logged out successfully" });
  } catch (error) {
    res
      .status(500)
      .json({ success: false, message: "Server error during logout" });
  }
});

module.exports = router;
