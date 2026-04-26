// routes/auth.js
const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const User = require("../models/User");
const {
  sendVerificationCode,
  sendPasswordResetEmail,
} = require("../utils/emailServices");
const { generateToken } = require("../utils/authMiddleware");

// Generate random 6-digit code
const generateVerificationCode = () => {
  return crypto.randomInt(100000, 999999).toString();
};

// Check if email already exists
router.post("/check-email", async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        exists: false,
        message: "Email is required",
      });
    }

    // Only flag as taken if the account is fully verified
    const existingUser = await User.findOne({ email: email.toLowerCase() });

    if (existingUser && existingUser.isVerified) {
      return res.status(200).json({
        exists: true,
        message: "Email is already registered",
      });
    }

    return res.status(200).json({
      exists: false,
      message: "Email is available",
    });
  } catch (error) {
    console.error("Check email error:", error);
    return res.status(500).json({
      exists: false,
      message: "Error checking email availability",
    });
  }
});

// Check if full name already exists
router.post("/check-name", async (req, res) => {
  try {
    const { fullName } = req.body;

    if (!fullName) {
      return res.status(400).json({
        exists: false,
        message: "Name is required",
      });
    }

    // Normalize the name (trim and convert to lowercase for comparison)
    const normalizedName = fullName.trim().toLowerCase();

    // Only flag as taken if the account is fully verified
    const existingUser = await User.findOne({
      fullName: { $regex: new RegExp(`^${normalizedName}$`, "i") },
    });

    if (existingUser && existingUser.isVerified) {
      return res.status(200).json({
        exists: true,
        message: "This name is already registered",
      });
    }

    return res.status(200).json({
      exists: false,
      message: "Name is available",
    });
  } catch (error) {
    console.error("Check name error:", error);
    return res.status(500).json({
      exists: false,
      message: "Error checking name availability",
    });
  }
});

// Sign up - Step 1: Create user and send verification code
router.post("/signup", async (req, res) => {
  try {
    const {
      fullName,
      email,
      password,
      preferredCourse,
      agreeToTerms,
      address,
      school,
    } = req.body;

    // Validate required fields
    if (!fullName || !email || !password) {
      return res.status(400).json({
        message: "Full name, email, and password are required",
      });
    }

    if (!agreeToTerms) {
      return res.status(400).json({
        message: "You must agree to the Terms and Conditions",
      });
    }

    const normalizedEmail = email.toLowerCase();
    const normalizedName = fullName.trim().toLowerCase();

    // Check if email already exists
    const existingEmail = await User.findOne({ email: normalizedEmail });
    if (existingEmail) {
      // If account is fully verified, block re-registration
      if (existingEmail.isVerified) {
        return res.status(400).json({
          message:
            "This email is already registered. Please use a different email or sign in.",
        });
      }

      // Account exists but is unverified (user navigated away before verifying)
      // Refresh their verification code and re-send the email
      const verificationCode = generateVerificationCode();
      existingEmail.verificationCode = verificationCode;
      existingEmail.verificationCodeExpires = new Date(
        Date.now() + 10 * 60 * 1000,
      );
      // Update password in case the user typed a different one this time
      existingEmail.password = password;
      existingEmail.preferredCourse =
        preferredCourse || existingEmail.preferredCourse;
      existingEmail.address = address?.trim() || existingEmail.address;
      existingEmail.school = school?.trim() || existingEmail.school;
      await existingEmail.save();

      const emailSent = await sendVerificationCode(
        normalizedEmail,
        existingEmail.fullName,
        verificationCode,
      );
      if (!emailSent) {
        return res
          .status(500)
          .json({
            message: "Failed to send verification email. Please try again.",
          });
      }

      return res.status(200).json({
        success: true,
        pendingVerification: true,
        message:
          "📧 A new verification code has been sent to your email. Please check your inbox.",
        user: {
          id: existingEmail._id,
          fullName: existingEmail.fullName,
          email: existingEmail.email,
        },
      });
    }

    // Check if name already exists (only block if verified)
    const existingName = await User.findOne({
      fullName: { $regex: new RegExp(`^${normalizedName}$`, "i") },
    });
    if (existingName && existingName.isVerified) {
      return res.status(400).json({
        message:
          "This name is already registered. Please use your full legal name or a variation.",
      });
    }

    // Generate verification code
    const verificationCode = generateVerificationCode();
    const verificationCodeExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // Create new user
    const newUser = await User.create({
      fullName: fullName.trim(),
      email: normalizedEmail,
      password,
      preferredCourse: preferredCourse || "Undecided",
      address: address ? address.trim() : null,
      school: school ? school.trim() : null,
      verificationCode,
      verificationCodeExpires,
      isVerified: false,
    });

    // Send verification email
    const emailSent = await sendVerificationCode(
      normalizedEmail,
      fullName,
      verificationCode,
    );

    if (!emailSent) {
      // Clean up the created user if email sending fails
      await User.findByIdAndDelete(newUser._id);
      return res.status(500).json({
        message: "Failed to send verification email. Please try again.",
      });
    }

    res.status(201).json({
      success: true,
      message:
        "📧 Verification code sent to your email. Please check your inbox.",
      user: {
        id: newUser._id,
        fullName: newUser.fullName,
        email: newUser.email,
      },
    });
  } catch (error) {
    console.error("Signup error:", error);
    return res.status(500).json({
      message: "Error creating account. Please try again.",
    });
  }
});

// Verify email - Step 2: Verify the code
router.post("/verify-email", async (req, res) => {
  try {
    const { email, code } = req.body;

    if (!email || !code) {
      return res.status(400).json({
        message: "Email and verification code are required",
      });
    }

    const user = await User.findOne({ email });

    if (!user) {
      return res.status(400).json({
        message: "User not found. Please sign up first.",
      });
    }

    if (user.isVerified) {
      return res.status(400).json({
        message: "Email already verified. You can log in now.",
      });
    }

    if (user.verificationCode !== code) {
      return res.status(400).json({
        message: "Invalid verification code. Please check and try again.",
      });
    }

    if (user.verificationCodeExpires < new Date()) {
      return res.status(400).json({
        message: "Verification code has expired. Please request a new one.",
      });
    }

    // Mark user as verified and clear verification data
    user.isVerified = true;
    user.verificationCode = undefined;
    user.verificationCodeExpires = undefined;
    await user.save();

    // Generate JWT token for immediate login
    const token = generateToken(user._id, user.email);

    res.json({
      success: true,
      message: "✅ Email verified successfully! Welcome to CCDI Sorsogon!",
      token,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        preferredCourse: user.preferredCourse,
      },
    });
  } catch (error) {
    console.error("Verification error:", error);
    res.status(500).json({
      message: "Server error during verification",
    });
  }
});

// Resend verification code
router.post("/resend-code", async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        message: "Email is required",
      });
    }

    const user = await User.findOne({ email });

    if (!user) {
      return res.status(400).json({
        message: "User not found. Please sign up first.",
      });
    }

    if (user.isVerified) {
      return res.status(400).json({
        message: "Email already verified. You can log in now.",
      });
    }

    // Generate new verification code
    const verificationCode = generateVerificationCode();
    const verificationCodeExpires = new Date(Date.now() + 10 * 60 * 1000);

    user.verificationCode = verificationCode;
    user.verificationCodeExpires = verificationCodeExpires;
    await user.save();

    // Send verification email
    const emailSent = await sendVerificationCode(
      email,
      user.fullName,
      verificationCode,
    );

    if (!emailSent) {
      return res.status(500).json({
        message: "Failed to send verification email",
      });
    }

    res.json({
      message: "📬 New verification code sent to your email",
    });
  } catch (error) {
    console.error("Resend error:", error);
    res.status(500).json({
      message: "Server error while resending code",
    });
  }
});

// Login
router.post("/login", async (req, res) => {
  try {
    const { fullName, email, password } = req.body;

    // 1. Check if all fields are provided
    if (!email || !password || !fullName) {
      return res.status(400).json({
        message: "Student Name, Email and password are required",
      });
    }

    // 2. Find user by email
    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({
        message: "Invalid email or password",
      });
    }

    // 3. Verify Name (Case-insensitive check is usually better for names)
    // We trim both to avoid errors with accidental spaces
    if (user.fullName.trim().toLowerCase() !== fullName.trim().toLowerCase()) {
      return res.status(400).json({
        message:
          "The Student Name provided does not match our records for this email.",
      });
    }

    // 4. Check if user is verified
    if (!user.isVerified) {
      return res.status(400).json({
        message: "📧 Please verify your email first.",
      });
    }

    // 5. Check password
    const isPasswordCorrect = await user.correctPassword(
      password,
      user.password,
    );
    if (!isPasswordCorrect) {
      return res.status(400).json({
        success: false,
        message: "Invalid email or password",
      });
    }

    // Generate JWT token
    const token = generateToken(user._id, user.email);

    res.json({
      success: true,
      message: "✅ Login successful!",
      token,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        preferredCourse: user.preferredCourse,
      },
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ message: "Server error during login" });
  }
});

// 🔐 NEW: Forgot Password - Send reset code
router.post("/forgot-password", async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        message: "Email is required",
      });
    }

    // Find user by email
    const user = await User.findOne({ email: email.toLowerCase() });

    if (!user) {
      // For security, don't reveal if email exists or not
      return res.json({
        message:
          "If an account exists with this email, you will receive a password reset code shortly.",
      });
    }

    // Check if user is verified
    if (!user.isVerified) {
      return res.status(400).json({
        message: "Please verify your email first before resetting password.",
      });
    }

    // Generate 6-digit reset code (similar to verification code)
    const resetCode = generateVerificationCode();
    const resetCodeExpires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    // Save reset code to user
    user.passwordResetCode = resetCode;
    user.passwordResetExpires = resetCodeExpires;
    await user.save();

    // Send reset email
    const emailSent = await sendPasswordResetEmail(
      email,
      user.fullName,
      resetCode,
    );

    if (!emailSent) {
      return res.status(500).json({
        message: "Failed to send password reset email. Please try again.",
      });
    }

    res.json({
      message:
        "🔐 Password reset code sent to your email. Please check your inbox.",
    });
  } catch (error) {
    console.error("Forgot password error:", error);
    res.status(500).json({
      message: "Server error while processing password reset",
    });
  }
});

// 🔐 NEW: Verify Reset Code
router.post("/verify-reset-code", async (req, res) => {
  try {
    const { email, code } = req.body;

    if (!email || !code) {
      return res.status(400).json({
        message: "Email and reset code are required",
      });
    }

    const user = await User.findOne({ email: email.toLowerCase() });

    if (!user) {
      return res.status(400).json({
        message: "Invalid reset code",
      });
    }

    if (!user.passwordResetCode) {
      return res.status(400).json({
        message: "No password reset requested for this account",
      });
    }

    if (user.passwordResetCode !== code) {
      return res.status(400).json({
        message: "Invalid reset code. Please check and try again.",
      });
    }

    if (user.passwordResetExpires < new Date()) {
      return res.status(400).json({
        message: "Reset code has expired. Please request a new one.",
      });
    }

    // Code is valid - return success
    res.json({
      message: "✅ Reset code verified successfully",
      email: user.email,
    });
  } catch (error) {
    console.error("Verify reset code error:", error);
    res.status(500).json({
      message: "Server error while verifying reset code",
    });
  }
});

// 🔐 NEW: Reset Password
router.post("/reset-password", async (req, res) => {
  try {
    const { email, code, newPassword } = req.body;

    if (!email || !code || !newPassword) {
      return res.status(400).json({
        message: "Email, reset code, and new password are required",
      });
    }

    // Validate password strength
    if (newPassword.length < 8) {
      return res.status(400).json({
        message: "Password must be at least 8 characters long",
      });
    }

    const user = await User.findOne({ email: email.toLowerCase() });

    if (!user) {
      return res.status(400).json({
        message: "Invalid reset code",
      });
    }

    if (!user.passwordResetCode || user.passwordResetCode !== code) {
      return res.status(400).json({
        message: "Invalid reset code",
      });
    }

    if (user.passwordResetExpires < new Date()) {
      return res.status(400).json({
        message: "Reset code has expired. Please request a new one.",
      });
    }

    // Update password (will be hashed by the pre-save middleware in User model)
    user.password = newPassword;
    user.passwordResetCode = undefined;
    user.passwordResetExpires = undefined;
    await user.save();

    res.json({
      message:
        "✅ Password reset successfully! You can now log in with your new password.",
    });
  } catch (error) {
    console.error("Reset password error:", error);
    res.status(500).json({
      message: "Server error while resetting password",
    });
  }
});

// 🔐 NEW: Resend Reset Code
router.post("/resend-reset-code", async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        message: "Email is required",
      });
    }

    const user = await User.findOne({ email: email.toLowerCase() });

    if (!user) {
      // For security, don't reveal if email exists
      return res.json({
        message:
          "If an account exists with this email, you will receive a new reset code shortly.",
      });
    }

    // Generate new reset code
    const resetCode = generateVerificationCode();
    const resetCodeExpires = new Date(Date.now() + 15 * 60 * 1000);

    user.passwordResetCode = resetCode;
    user.passwordResetExpires = resetCodeExpires;
    await user.save();

    // Send reset email
    const emailSent = await sendPasswordResetEmail(
      email,
      user.fullName,
      resetCode,
    );

    if (!emailSent) {
      return res.status(500).json({
        message: "Failed to send reset code",
      });
    }

    res.json({
      message: "📬 New reset code sent to your email",
    });
  } catch (error) {
    console.error("Resend reset code error:", error);
    res.status(500).json({
      message: "Server error while resending reset code",
    });
  }
});

module.exports = router;
