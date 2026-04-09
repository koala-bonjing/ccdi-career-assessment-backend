const express = require("express");
const router = express.Router();
const User = require("../models/User");
const Evaluation = require("../models/Evaluation");
const { authMiddleware, requireAdmin } = require("../utils/authMiddleware");

// GET all users (admin only)
router.get("/", authMiddleware, requireAdmin, async (req, res) => {
  try {
    // Optional: Add admin check here
    // if (!req.user?.isAdmin) return res.status(403).json({ message: "Admin access required" });

    const users = await User.find()
      .select("-password -__v") // Exclude sensitive fields
      .sort({ createdAt: -1 });

    res.status(200).json({ success: true, users });
  } catch (error) {
    console.error("Fetch users error:", error);
    res.status(500).json({ message: "Error fetching users" });
  }
});

// GET route to fetch evaluations with user names
router.get("/get-evaluation", authMiddleware, async (req, res) => {
  try {
    const evaluations = await Evaluation.find().populate("userId", "name");
    res.status(200).json({ success: true, evaluations });
  } catch (error) {
    console.error("Fetch error:", error);
    res.status(500).json({ message: "Error fetching evaluations" });
  }
});

router.get("/get-evaluations/:userId", authMiddleware, async (req, res) => {
  try {
    const { userId } = req.params;

    // 1. Find evaluations specifically for this user
    // 2. Sort by newest first (-1)
    const evaluations = await Evaluation.find({ userId: userId }).sort({
      submissionDate: -1,
    });

    // IMPORTANT: Return inside a "data" key to match your frontend apiFetch
    res.status(200).json({ data: evaluations });
  } catch (error) {
    console.error("Fetch error:", error);
    res.status(500).json({ message: "Error fetching evaluations" });
  }
});

// ─────────────────────────────────────────────────────────────
// ✏️ PUT /api/users/:id - Update user name and email
// ─────────────────────────────────────────────────────────────
router.put("/:id", authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, email } = req.body;

    // Validate ObjectId
    if (!id.match(/^[0-9a-fA-F]{24}$/)) {
      return res.status(400).json({
        success: false,
        message: "Invalid user ID",
      });
    }

    // Check if at least one field is provided
    if (!name && !email) {
      return res.status(400).json({
        success: false,
        message: "At least one field (name or email) is required",
      });
    }

    // Build update object with only provided fields
    const updateData = {};
    if (name) updateData.name = name;
    if (email) updateData.email = email;

    // Add updated timestamp if your schema has it
    updateData.updatedAt = new Date();

    // Update the user
    const updatedUser = await User.findByIdAndUpdate(
      id,
      { $set: updateData },
      { new: true, runValidators: true },
    ).select("-password -__v");

    if (!updatedUser) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // Also update all evaluations for this user to keep them in sync
    if (name || email) {
      const evaluationUpdate = {};
      if (name) evaluationUpdate.userName = name;
      if (email) evaluationUpdate.userEmail = email;

      await Evaluation.updateMany({ userId: id }, { $set: evaluationUpdate });
    }

    res.status(200).json({
      success: true,
      message: "User updated successfully",
      user: updatedUser,
    });
  } catch (error) {
    console.error("❌ Update user error:", error);

    // Handle duplicate email error
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "Email already exists",
      });
    }

    // Handle validation errors
    if (error.name === "ValidationError") {
      return res.status(400).json({
        success: false,
        message: Object.values(error.errors)
          .map((e) => e.message)
          .join(", "),
      });
    }

    res.status(500).json({
      success: false,
      message: "Error updating user",
    });
  }
});

// ─────────────────────────────────────────────────────────────
// DELETE /api/users/:id - Delete user
// ─────────────────────────────────────────────────────────────
router.delete("/:id", authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    if (!id.match(/^[0-9a-fA-F]{24}$/)) {
      return res.status(400).json({
        success: false,
        message: "Invalid user ID",
      });
    }

    // Delete the user
    const deletedUser = await User.findByIdAndDelete(id);

    if (!deletedUser) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // Optionally delete all evaluations for this user
    await Evaluation.deleteMany({ userId: id });

    res.status(200).json({
      success: true,
      message: "User and associated evaluations deleted successfully",
    });
  } catch (error) {
    console.error("❌ Delete user error:", error);
    res.status(500).json({
      success: false,
      message: "Error deleting user",
    });
  }
});

module.exports = router;
