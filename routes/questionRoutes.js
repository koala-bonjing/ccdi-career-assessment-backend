// routes/questions.js
const express = require("express");
const router = express.Router();
const Question = require("../models/Question");

// Get all questions for assessment (grouped by category)
router.get("/", async (req, res) => {
  try {
    const questions = await Question.find({ isActive: true }).sort({
      category: 1,
      order: 1,
    });

    // Group by category for frontend
    const groupedQuestions = {
      foundationalAssessment: [], // ✅ ADD THIS
      academicAptitude: [],
      technicalSkills: [],
      careerInterest: [],
      learningWorkStyle: [],
    };

    questions.forEach((question) => {
      // Make sure the category exists in groupedQuestions
      if (groupedQuestions[question.category]) {
        groupedQuestions[question.category].push({
          _id: question._id.toString(),
          questionText: question.questionText,
          category: question.category,
          subCategory: question.subCategory,
          program: question.program,
          correctAnswer: question.correctAnswer,
          weight: question.weight,
          options: question.options,
          helperText: question.helperText, // ✅ ADD THIS
        });
      }
    });

    // Debug log to verify
    console.log("📊 Questions Count:", {
      foundational: groupedQuestions.foundationalAssessment.length,
      academic: groupedQuestions.academicAptitude.length,
      technical: groupedQuestions.technicalSkills.length,
      career: groupedQuestions.careerInterest.length,
      learning: groupedQuestions.learningWorkStyle.length,
    });

    // Log first foundational question to verify structure
    if (groupedQuestions.foundationalAssessment.length > 0) {
      console.log(
        "📝 Sample Foundational Question:",
        groupedQuestions.foundationalAssessment[0],
      );
    }

    res.json(groupedQuestions);
  } catch (error) {
    console.error("❌ Error fetching questions:", error);
    res.status(500).json({ message: error.message });
  }
});

// Get all questions (flat list - for admin)
router.get("/questions", async (req, res) => {
  try {
    const questions = await Question.find();
    res.json(questions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Add new question (admin)
router.post("/", async (req, res) => {
  try {
    const question = new Question(req.body);
    await question.save();
    res.status(201).json(question);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Add multiple questions at once
router.post("/bulk", async (req, res) => {
  try {
    const questions = await Question.insertMany(req.body);
    res.status(201).json({
      message: `Successfully added ${questions.length} questions`,
      questions,
    });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Update question (admin)
router.put("/:id", async (req, res) => {
  try {
    const question = await Question.findByIdAndUpdate(req.params.id, req.body, {
      new: true,
    });
    res.json(question);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

module.exports = router;
