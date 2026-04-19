// models/Admin.js
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const adminSchema = new mongoose.Schema(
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
      minlength: 8, // stricter than students
    },
    role: {
      type: String,
      enum: ["admin", "superadmin"],
      default: "admin",
    },

    // ── 2FA ───────────────────────────────────────────────────
    totpSecret: {
      type: String,
      default: null,
      select: false, // never returned unless explicitly requested
    },
    totpEnabled: {
      type: Boolean,
      default: false,
    },

    // ── Lockout tracking ──────────────────────────────────────
    failedLoginAttempts: {
      type: Number,
      default: 0,
    },
    lockedUntil: {
      type: Date,
      default: null,
    },

    // ── Audit trail ───────────────────────────────────────────
    lastLoginAt: {
      type: Date,
      default: null,
    },
    lastLoginIp: {
      type: String,
      default: null,
    },

    isActive: {
      type: Boolean,
      default: true, // set to false to disable without deleting
    },
  },
  {
    timestamps: true,
  },
);

// ── Indexes ────────────────────────────────────────────────────
adminSchema.index({ email: 1 });
adminSchema.index({ role: 1 });

// ── Hash password before saving ────────────────────────────────
adminSchema.pre("save", async function (next) {
  if (!this.isModified("password")) return next();
  this.password = await bcrypt.hash(this.password, 12);
  next();
});

// ── Instance methods ───────────────────────────────────────────

adminSchema.methods.correctPassword = async function (candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

adminSchema.methods.isLocked = function () {
  return this.lockedUntil && this.lockedUntil > new Date();
};

// Increments failed attempts — locks for 30 min after 5 failures
adminSchema.methods.recordFailedLogin = async function () {
  this.failedLoginAttempts += 1;
  if (this.failedLoginAttempts >= 5) {
    this.lockedUntil = new Date(Date.now() + 30 * 60 * 1000);
    this.failedLoginAttempts = 0;
  }
  await this.save();
};

adminSchema.methods.recordSuccessfulLogin = async function (ip) {
  this.failedLoginAttempts = 0;
  this.lockedUntil = null;
  this.lastLoginAt = new Date();
  this.lastLoginIp = ip || null;
  await this.save();
};

module.exports = mongoose.model("Admin", adminSchema);
