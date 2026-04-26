const express = require("express");
const router = express.Router();
const User = require("../models/User");
const Evaluation = require("../models/Evaluation");
const { requireAdmin } = require("../utils/adminAuthMiddleware"); // ← swapped

// GET all users (admin only)
router.get("/", requireAdmin, async (req, res) => {
  try {
    const users = await User.find()
      .select("-password -__v")
      .sort({ createdAt: -1 });

    res.status(200).json({ success: true, users });
  } catch (error) {
    console.error("Fetch users error:", error);
    res.status(500).json({ message: "Error fetching users" });
  }
});

// GET evaluations with user names
router.get("/get-evaluation", requireAdmin, async (req, res) => {
  try {
    const evaluations = await Evaluation.find().populate("userId", "name");
    res.status(200).json({ success: true, evaluations });
  } catch (error) {
    console.error("Fetch error:", error);
    res.status(500).json({ message: "Error fetching evaluations" });
  }
});

// GET evaluations by userId
router.get("/get-evaluations/:userId", requireAdmin, async (req, res) => {
  try {
    const { userId } = req.params;
    const evaluations = await Evaluation.find({ userId }).sort({
      submissionDate: -1,
    });
    res.status(200).json({ data: evaluations });
  } catch (error) {
    console.error("Fetch error:", error);
    res.status(500).json({ message: "Error fetching evaluations" });
  }
});

// PUT /api/users/:id - Update user
router.put("/:id", requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { fullName, email } = req.body;

    if (!id.match(/^[0-9a-fA-F]{24}$/)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid user ID" });
    }

    if (!fullName && !email) {
      return res.status(400).json({
        success: false,
        message: "At least one field (fullName or email) is required",
      });
    }

    const updateData = {};
    if (fullName) updateData.fullName = fullName;
    if (email) updateData.email = email;
    if (req.body.address !== undefined) updateData.address = req.body.address;
    if (req.body.school !== undefined) updateData.school = req.body.school;
    updateData.updatedAt = new Date();

    const updatedUser = await User.findByIdAndUpdate(
      id,
      { $set: updateData },
      { new: true, runValidators: true },
    ).select("-password -__v");

    if (!updatedUser) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    const evaluationUpdate = {};
    if (fullName) evaluationUpdate.userName = fullName;
    if (email) evaluationUpdate.userEmail = email;
    await Evaluation.updateMany({ userId: id }, { $set: evaluationUpdate });

    res.status(200).json({
      success: true,
      message: "User updated successfully",
      user: updatedUser,
    });
  } catch (error) {
    console.error("❌ Update user error:", error);
    if (error.code === 11000) {
      return res
        .status(409)
        .json({ success: false, message: "Email already exists" });
    }
    if (error.name === "ValidationError") {
      return res.status(400).json({
        success: false,
        message: Object.values(error.errors)
          .map((e) => e.message)
          .join(", "),
      });
    }
    res.status(500).json({ success: false, message: "Error updating user" });
  }
});

// DELETE /api/users/:id - Delete user
router.delete("/:id", requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    if (!id.match(/^[0-9a-fA-F]{24}$/)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid user ID" });
    }

    const deletedUser = await User.findByIdAndDelete(id);

    if (!deletedUser) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    await Evaluation.deleteMany({ userId: id });

    res.status(200).json({
      success: true,
      message: "User and associated evaluations deleted successfully",
    });
  } catch (error) {
    console.error("❌ Delete user error:", error);
    res.status(500).json({ success: false, message: "Error updating user" });
  }
});

module.exports = router;
