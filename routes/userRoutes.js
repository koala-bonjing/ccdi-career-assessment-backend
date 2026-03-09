const express = require("express");
const router = express.Router();
const User = require("../models/User");
const Evaluation = require("../models/Evaluation"); // ✅ Don't forget this

// GET all users (admin only)
router.get("/", async (req, res) => {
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
router.get("/get-evaluation", async (req, res) => {
  try {
    const evaluations = await Evaluation.find().populate("userId", "name");
    res.status(200).json({ success: true, evaluations });
  } catch (error) {
    console.error("Fetch error:", error);
    res.status(500).json({ message: "Error fetching evaluations" });
  }
});

router.get("/get-evaluations/:userId", async (req, res) => {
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

module.exports = router;
