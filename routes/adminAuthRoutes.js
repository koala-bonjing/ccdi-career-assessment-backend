// routes/adminAuthRoutes.js
const express = require("express");
const router = express.Router();
const { authenticator } = require("otplib");
const qrcode = require("qrcode");
const Admin = require("../models/Admin");
const {
  generateAdminToken,
  generateTempAdminToken,
  requireAdmin,
} = require("../utils/adminAuthMiddleware");

// ─────────────────────────────────────────────────────────────
// POST /api/admin/auth/login
// ─────────────────────────────────────────────────────────────
router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res
        .status(400)
        .json({ success: false, message: "Email and password are required." });
    }

    const admin = await Admin.findOne({ email: email.toLowerCase() }).select(
      "+totpSecret",
    );

    if (!admin || !admin.isActive) {
      return res
        .status(401)
        .json({ success: false, message: "Invalid credentials." });
    }

    if (admin.isLocked()) {
      const minutesLeft = Math.ceil((admin.lockedUntil - new Date()) / 60000);
      return res
        .status(423)
        .json({
          success: false,
          message: `Account locked. Try again in ${minutesLeft} minute(s).`,
        });
    }

    const passwordOk = await admin.correctPassword(password);
    if (!passwordOk) {
      await admin.recordFailedLogin();
      return res
        .status(401)
        .json({ success: false, message: "Invalid credentials." });
    }

    if (admin.totpEnabled) {
      const tempToken = generateTempAdminToken(admin._id, admin.email);
      return res.status(200).json({
        success: true,
        requiresTOTP: true,
        tempToken,
        message: "Enter your authenticator code.",
      });
    }

    // No TOTP yet — log in and prompt setup
    await admin.recordSuccessfulLogin(req.ip);
    const token = generateAdminToken(admin._id, admin.email, admin.role);

    return res.status(200).json({
      success: true,
      requiresTOTP: false,
      totpSetupRequired: true,
      token,
      admin: {
        id: admin._id,
        fullName: admin.fullName,
        email: admin.email,
        role: admin.role,
        lastLoginAt: admin.lastLoginAt,
      },
    });
  } catch (error) {
    console.error("Admin login error:", error);
    res.status(500).json({ success: false, message: "Server error." });
  }
});

// ─────────────────────────────────────────────────────────────
// POST /api/admin/auth/verify-totp
// ─────────────────────────────────────────────────────────────
router.post("/verify-totp", async (req, res) => {
  try {
    const { tempToken, totpCode } = req.body;

    if (!tempToken || !totpCode) {
      return res
        .status(400)
        .json({ success: false, message: "Token and code are required." });
    }

    let decoded;
    try {
      decoded = require("jsonwebtoken").verify(
        tempToken,
        process.env.ADMIN_JWT_SECRET || "fallback_secret_for_development",
      );
    } catch {
      return res
        .status(401)
        .json({ success: false, message: "Invalid or expired session." });
    }

    if (decoded.role !== "pending_admin") {
      return res
        .status(401)
        .json({ success: false, message: "Invalid session." });
    }

    const admin = await Admin.findById(decoded.userId).select("+totpSecret");

    if (!admin || !admin.isActive || !admin.totpEnabled || !admin.totpSecret) {
      return res
        .status(401)
        .json({ success: false, message: "Invalid session." });
    }

    const isValid = authenticator.verify({
      token: totpCode.replace(/\s/g, ""),
      secret: admin.totpSecret,
    });

    if (!isValid) {
      await admin.recordFailedLogin();
      return res
        .status(401)
        .json({ success: false, message: "Invalid authenticator code." });
    }

    await admin.recordSuccessfulLogin(req.ip);
    const token = generateAdminToken(admin._id, admin.email, admin.role);

    res.status(200).json({
      success: true,
      token,
      admin: {
        id: admin._id,
        fullName: admin.fullName,
        email: admin.email,
        role: admin.role,
        lastLoginAt: admin.lastLoginAt,
      },
    });
  } catch (error) {
    console.error("Verify TOTP error:", error);
    res.status(500).json({ success: false, message: "Server error." });
  }
});

// ─────────────────────────────────────────────────────────────
// POST /api/admin/auth/setup-totp
// ─────────────────────────────────────────────────────────────
router.post("/setup-totp", requireAdmin, async (req, res) => {
  try {
    const admin = await Admin.findById(req.admin.userId).select("+totpSecret");

    if (admin.totpEnabled) {
      return res
        .status(400)
        .json({ success: false, message: "2FA is already enabled." });
    }

    const secret = authenticator.generateSecret();
    const otpAuthUrl = authenticator.keyuri(
      admin.email,
      "CCDI Sorsogon Admin",
      secret,
    );
    const qrCode = await qrcode.toDataURL(otpAuthUrl);

    admin.totpSecret = secret;
    await admin.save();

    res.status(200).json({
      success: true,
      qrCode,
      secret,
      message: "Scan the QR code then confirm with your first code.",
    });
  } catch (error) {
    console.error("Setup TOTP error:", error);
    res.status(500).json({ success: false, message: "Server error." });
  }
});

// POST /api/admin/auth/confirm-totp
router.post("/confirm-totp", requireAdmin, async (req, res) => {
  try {
    const { totpCode } = req.body;
    if (!totpCode) {
      return res
        .status(400)
        .json({ success: false, message: "Code is required." });
    }

    const admin = await Admin.findById(req.admin.userId).select(
      "+totpSecret +pendingTotpSecret",
    );

    if (!admin.pendingTotpSecret) {
      return res
        .status(400)
        .json({ success: false, message: "Call /setup-totp first." });
    }
    if (admin.totpEnabled) {
      return res
        .status(400)
        .json({ success: false, message: "2FA already enabled." });
    }

    const isValid = authenticator.verify({
      token: totpCode.replace(/\s/g, ""),
      secret: admin.pendingTotpSecret,
    });

    if (!isValid) {
      return res
        .status(401)
        .json({ success: false, message: "Invalid code. Try again." });
    }

    admin.totpSecret = admin.pendingTotpSecret;
    admin.pendingTotpSecret = undefined;
    admin.totpEnabled = true;
    await admin.save();

    // ✅ Issue a fresh full token now that setup is complete
    const token = generateAdminToken(admin._id, admin.email, admin.role);

    res.status(200).json({
      success: true,
      message: "2FA enabled successfully.",
      token, // ← new
      admin: {
        // ← new
        id: admin._id,
        fullName: admin.fullName,
        email: admin.email,
        role: admin.role,
        lastLoginAt: admin.lastLoginAt,
      },
    });
  } catch (error) {
    console.error("Confirm TOTP error:", error);
    res.status(500).json({ success: false, message: "Server error." });
  }
});

// ─────────────────────────────────────────────────────────────
// POST /api/admin/auth/logout
// ─────────────────────────────────────────────────────────────
router.post("/logout", requireAdmin, async (req, res) => {
  res.status(200).json({ success: true, message: "Logged out successfully." });
});

module.exports = router;
