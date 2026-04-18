const express = require("express");
const router = express.Router();
const Evaluation = require("../models/Evaluation");
const User = require("../models/User");
const { authMiddleware, requireAdmin } = require("../utils/authMiddleware");

// 1. GET / - List all (Admin)
router.get("/", authMiddleware, requireAdmin, async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      search = "",
      course = "",
      sortBy = "submissionDate",
      order = "desc",
    } = req.query;

    const filter = {};
    if (search) {
      filter.$or = [
        { userName: { $regex: search, $options: "i" } },
        { userEmail: { $regex: search, $options: "i" } },
        { recommendedCourse: { $regex: search, $options: "i" } },
      ];
    }
    if (course) filter.recommendedCourse = course;

    const [evaluations, total] = await Promise.all([
      Evaluation.find(filter)
        .sort({ [sortBy]: order === "asc" ? 1 : -1 })
        .limit(Number(limit))
        .skip((Number(page) - 1) * Number(limit))
        .lean(),
      Evaluation.countDocuments(filter),
    ]);

    res.status(200).json({
      success: true,
      data: evaluations,
      pagination: {
        page: Number(page),
        limit: Number(limit),
        total,
        pages: Math.ceil(total / Number(limit)),
      },
    });
  } catch (error) {
    console.error("❌ Fetch evaluations error:", error);
    res
      .status(500)
      .json({ success: false, message: "Error fetching evaluations" });
  }
});

// 2. GET /stats - Analytics (MUST be before /:id)
router.get("/stats", authMiddleware, async (req, res) => {
  try {
    const [total, byCourse, avgScores, recentCount] = await Promise.all([
      Evaluation.countDocuments(),
      Evaluation.aggregate([
        { $group: { _id: "$recommendedCourse", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Evaluation.aggregate([
        {
          $group: {
            _id: null,
            avgFoundational: { $avg: "$foundationalScore" },
            avgAcademic: { $avg: "$categoryScores.academic" },
            avgTechnical: { $avg: "$categoryScores.technical" },
            avgCareer: { $avg: "$categoryScores.career" },
            avgLogistics: { $avg: "$categoryScores.logistics" },
          },
        },
      ]),
      Evaluation.countDocuments({
        submissionDate: {
          $gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
        },
      }),
    ]);

    res.status(200).json({
      success: true,
      totalEvaluations: total,
      evaluationsByCourse: byCourse,
      averageScores: avgScores[0] || {},
      last7Days: recentCount,
    });
  } catch (error) {
    console.error("❌ Stats error:", error);
    res
      .status(500)
      .json({ success: false, message: "Error fetching statistics" });
  }
});

// 3. GET /user/:userId - By user (MUST be before /:id)
router.get("/user/:userId", authMiddleware, async (req, res) => {
  try {
    const { userId } = req.params;
    if (!userId.match(/^[0-9a-fA-F]{24}$/)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid user ID" });
    }
    const evaluations = await Evaluation.find({ userId })
      .sort({ submissionDate: -1 })
      .lean();
    res.status(200).json({ success: true, evaluations });
  } catch (error) {
    console.error("❌ Fetch user evaluations error:", error);
    res
      .status(500)
      .json({ success: false, message: "Error fetching evaluations" });
  }
});

// 4. POST / - Create
router.post("/", authMiddleware, async (req, res) => {
  try {
    const {
      userId,
      userName,
      userEmail,
      evaluation,
      detailedEvaluation,
      recommendations,
      recommendedCourse,
      percent,
      categoryScores,
      categoryExplanations,
      preparationNeeded,
      successRoadmap,
      examAnalysis,
      prerequisites,
      weakness,
      foundationalScore,
      submissionDate,
    } = req.body;

    if (!userId || !userName || !userEmail || !recommendedCourse) {
      return res.status(400).json({
        success: false,
        message:
          "Missing required fields: userId, userName, userEmail, recommendedCourse",
      });
    }

    const newEvaluation = new Evaluation({
      userId,
      userName,
      userEmail,
      evaluation: evaluation || "",
      detailedEvaluation: detailedEvaluation || "",
      recommendations: recommendations || "",
      recommendedCourse,
      percent: percent || {},
      categoryScores: categoryScores || {},
      categoryExplanations: categoryExplanations || {},
      preparationNeeded: preparationNeeded || [],
      successRoadmap: successRoadmap || "",
      examAnalysis: examAnalysis || "",
      prerequisites: prerequisites || "",
      weakness: weakness || "",
      foundationalScore: foundationalScore || 0,
      submissionDate: submissionDate || new Date(),
    });

    const saved = await newEvaluation.save();

    if (userId) {
      await User.findByIdAndUpdate(
        userId,
        { $setOnInsert: { preferredCourse: recommendedCourse } },
        { upsert: false },
      );
    }

    res.status(201).json({ success: true, saved });
  } catch (error) {
    console.error("❌ Create evaluation error:", error);
    if (error.code === 11000) {
      return res
        .status(409)
        .json({ success: false, message: "Evaluation already exists" });
    }
    if (error.name === "ValidationError") {
      return res.status(400).json({
        success: false,
        message: Object.values(error.errors)
          .map((e) => e.message)
          .join(", "),
      });
    }
    res
      .status(500)
      .json({ success: false, message: "Error creating evaluation" });
  }
});

// 5. GET /:id - Single (param routes LAST)
router.get("/:id", authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    if (!id.match(/^[0-9a-fA-F]{24}$/)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid evaluation ID" });
    }
    const evaluation = await Evaluation.findById(id).lean();
    if (!evaluation) {
      return res
        .status(404)
        .json({ success: false, message: "Evaluation not found" });
    }
    res.status(200).json({ success: true, data: evaluation });
  } catch (error) {
    console.error("❌ Fetch evaluation error:", error);
    res
      .status(500)
      .json({ success: false, message: "Error fetching evaluation" });
  }
});

// 6. PUT /:id - Update
router.put("/:id", authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;

    if (!id.match(/^[0-9a-fA-F]{24}$/)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid evaluation ID" });
    }

    const allowedUpdates = [
      "evaluation",
      "detailedEvaluation",
      "recommendations",
      "recommendedCourse",
      "percent",
      "categoryScores",
      "categoryExplanations",
      "preparationNeeded",
      "successRoadmap",
      "examAnalysis",
      "prerequisites",
      "weakness",
      "foundationalScore",
    ];

    const filteredUpdate = {};
    for (const key of allowedUpdates) {
      if (updateData[key] !== undefined) filteredUpdate[key] = updateData[key];
    }

    const updated = await Evaluation.findByIdAndUpdate(
      id,
      { $set: filteredUpdate, updatedAt: new Date() },
      { new: true, runValidators: true },
    ).lean();

    if (!updated) {
      return res
        .status(404)
        .json({ success: false, message: "Evaluation not found" });
    }
    res.status(200).json({ success: true, updated });
  } catch (error) {
    console.error("❌ Update evaluation error:", error);
    res
      .status(500)
      .json({ success: false, message: "Error updating evaluation" });
  }
});

// 7. DELETE /:id - Delete
router.delete("/:id", authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    if (!id.match(/^[0-9a-fA-F]{24}$/)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid evaluation ID" });
    }
    const deleted = await Evaluation.findByIdAndDelete(id);
    if (!deleted) {
      return res
        .status(404)
        .json({ success: false, message: "Evaluation not found" });
    }
    res
      .status(200)
      .json({ success: true, message: "Evaluation deleted successfully" });
  } catch (error) {
    console.error("❌ Delete evaluation error:", error);
    res
      .status(500)
      .json({ success: false, message: "Error deleting evaluation" });
  }
});

module.exports = router;
