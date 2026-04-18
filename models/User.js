// models/User.js
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const userSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      required: true,
      minlength: 6,
    },
    preferredCourse: {
      type: String,
      enum: [
        "Undecided",
        "BSCS",
        "BSIT",
        "BSIS",
        "BSET Electronics Technology",
        "BSET Electrical Technology",
        "ACT - Multimedia & Animation",
        "ACT - Programming",
        "ACT - Networking",
      ],
      default: "Undecided",
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    verificationCode: {
      type: String,
      default: null,
    },
    verificationCodeExpires: {
      type: Date,
      default: null,
    },
    passwordResetCode: {
      type: String,
      default: null,
    },
    passwordResetExpires: {
      type: Date,
      default: null,
    },
    assessmentHistory: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "AssessmentSession",
      },
    ],

    // ─── Admin fields ──────────────────────────────────────────
    isAdmin: {
      type: Boolean,
      default: false,
    },
    // Granular roles for future-proofing (optional but recommended)
    role: {
      type: String,
      enum: ["student", "admin", "superadmin"],
      default: "student",
    },
    // TOTP 2FA
    totpSecret: {
      type: String,
      default: null,
      select: false, // never returned in queries unless explicitly asked
    },
    totpEnabled: {
      type: Boolean,
      default: false,
    },
    // Admin audit trail
    lastAdminLogin: {
      type: Date,
      default: null,
    },
    failedAdminLoginAttempts: {
      type: Number,
      default: 0,
    },
    adminLockedUntil: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

// ── Indexes ────────────────────────────────────────────────────
userSchema.index({ isAdmin: 1 }); // fast admin lookups
userSchema.index({ email: 1, isAdmin: 1 });

// ── Hash password before saving ────────────────────────────────
userSchema.pre("save", async function (next) {
  if (!this.isModified("password")) return next();
  this.password = await bcrypt.hash(this.password, 12);
  next();
});

// ── Instance methods ───────────────────────────────────────────
userSchema.methods.correctPassword = async function (
  candidatePassword,
  userPassword,
) {
  return await bcrypt.compare(candidatePassword, userPassword);
};

// Check if admin account is locked out
userSchema.methods.isAdminLocked = function () {
  if (this.adminLockedUntil && this.adminLockedUntil > new Date()) {
    return true;
  }
  return false;
};

// Record a failed admin login — locks after 5 failures for 30 min
userSchema.methods.recordFailedAdminLogin = async function () {
  this.failedAdminLoginAttempts += 1;
  if (this.failedAdminLoginAttempts >= 5) {
    this.adminLockedUntil = new Date(Date.now() + 30 * 60 * 1000);
    this.failedAdminLoginAttempts = 0; // reset counter after locking
  }
  await this.save();
};

// Clear lockout on successful login
userSchema.methods.recordSuccessfulAdminLogin = async function () {
  this.failedAdminLoginAttempts = 0;
  this.adminLockedUntil = null;
  this.lastAdminLogin = new Date();
  await this.save();
};

module.exports = mongoose.model("User", userSchema);
