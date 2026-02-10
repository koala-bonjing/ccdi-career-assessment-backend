// routes/auth.js
const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const User = require("../models/User");
const { sendVerificationCode } = require("../utils/emailServices");

// Generate random 6-digit code
const generateVerificationCode = () => {
  return crypto.randomInt(100000, 999999).toString();
};

// Check if email already exists
router.post('/check-email', async (req, res) => {
  try {
    const { email } = req.body;
    
    if (!email) {
      return res.status(400).json({ 
        exists: false, 
        message: 'Email is required' 
      });
    }

    // Query your database to check if email exists
    const existingUser = await User.findOne({ email: email.toLowerCase() });
    
    if (existingUser) {
      return res.status(200).json({ 
        exists: true, 
        message: 'Email is already registered' 
      });
    }
    
    return res.status(200).json({ 
      exists: false, 
      message: 'Email is available' 
    });
    
  } catch (error) {
    console.error('Check email error:', error);
    return res.status(500).json({ 
      exists: false, 
      message: 'Error checking email availability' 
    });
  }
});

// Check if full name already exists
router.post('/check-name', async (req, res) => {
  try {
    const { fullName } = req.body;
    
    if (!fullName) {
      return res.status(400).json({ 
        exists: false, 
        message: 'Name is required' 
      });
    }

    // Normalize the name (trim and convert to lowercase for comparison)
    const normalizedName = fullName.trim().toLowerCase();
    
    // Query your database to check if name exists
    // Using case-insensitive search
    const existingUser = await User.findOne({ 
      fullName: { $regex: new RegExp(`^${normalizedName}$`, 'i') }
    });
    
    if (existingUser) {
      return res.status(200).json({ 
        exists: true, 
        message: 'This name is already registered' 
      });
    }
    
    return res.status(200).json({ 
      exists: false, 
      message: 'Name is available' 
    });
    
  } catch (error) {
    console.error('Check name error:', error);
    return res.status(500).json({ 
      exists: false, 
      message: 'Error checking name availability' 
    });
  }
});

// Sign up - Step 1: Create user and send verification code
router.post("/signup", async (req, res) => {
  try {
    const { fullName, email, password, preferredCourse, agreeToTerms } = req.body;
    
    // Validate required fields
    if (!fullName || !email || !password) {
      return res.status(400).json({ 
        message: 'Full name, email, and password are required' 
      });
    }

    if (!agreeToTerms) {
      return res.status(400).json({ 
        message: 'You must agree to the Terms and Conditions' 
      });
    }
    
    // Check if email already exists
    const existingEmail = await User.findOne({ email: email.toLowerCase() });
    if (existingEmail) {
      return res.status(400).json({ 
        message: 'This email is already registered. Please use a different email or sign in.' 
      });
    }
    
    // Check if name already exists
    const normalizedName = fullName.trim().toLowerCase();
    const existingName = await User.findOne({ 
      fullName: { $regex: new RegExp(`^${normalizedName}$`, 'i') }
    });
    if (existingName) {
      return res.status(400).json({ 
        message: 'This name is already registered. Please use your full legal name or a variation.' 
      });
    }
    
    // Generate verification code
    const verificationCode = generateVerificationCode();
    const verificationCodeExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // Create new user
    const newUser = await User.create({
      fullName: fullName.trim(),
      email: email.toLowerCase(),
      password,
      preferredCourse: preferredCourse || "Undecided",
      verificationCode,
      verificationCodeExpires,
      isVerified: false,
    });

    // Send verification email
    const emailSent = await sendVerificationCode(
      email,
      fullName,
      verificationCode
    );

    if (!emailSent) {
      // If email fails, you might want to delete the user or handle it differently
      return res.status(500).json({
        message: "Failed to send verification email. Please try again.",
      });
    }

    res.status(201).json({
      message: "📧 Verification code sent to your email. Please check your inbox.",
      user: {
        id: newUser._id,
        fullName: newUser.fullName,
        email: newUser.email,
      },
    });
    
  } catch (error) {
    console.error('Signup error:', error);
    return res.status(500).json({ 
      message: 'Error creating account. Please try again.' 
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

    res.json({
      message: "✅ Email verified successfully! Welcome to CCDI Sorsogon!",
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
        message: "Invalid email or password",
      });
    }

    res.json({
      message: "✅ Login successful!",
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

module.exports = router;