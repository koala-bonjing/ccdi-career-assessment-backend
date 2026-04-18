// models/AuditLog.js
const mongoose = require("mongoose");

const auditLogSchema = new mongoose.Schema(
  {
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    adminEmail: { type: String, required: true },
    action: {
      type: String,
      required: true,
      enum: [
        "ADMIN_LOGIN_SUCCESS",
        "ADMIN_LOGIN_FAILED",
        "ADMIN_LOGOUT",
        "TOTP_SETUP",
        "TOTP_VERIFIED",
        "USER_DELETED",
        "USER_UPDATED",
        "EVALUATION_DELETED",
        "EVALUATION_UPDATED",
      ],
    },
    targetId: { type: mongoose.Schema.Types.ObjectId, default: null },
    targetModel: { type: String, default: null },
    ip: { type: String },
    userAgent: { type: String },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

// Auto-delete logs older than 90 days
auditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90 });

module.exports = mongoose.model("AuditLog", auditLogSchema);