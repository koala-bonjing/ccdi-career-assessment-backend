// models/Question.js
const mongoose = require("mongoose");

const questionSchema = new mongoose.Schema(
  {
    questionText: {
      type: String,
      required: true,
      trim: true,
    },
    category: {
      type: String,
      enum: [
        "foundationalAssessment", // ✅ ADD THIS
        "academicAptitude",
        "technicalSkills",
        "careerInterest",
        "learningStyle",
        "learningWorkStyle",
      ],
      required: true,
    },
    questionType: {
      type: String,
      enum: ["multiple_choice", "self_assessment", "open_ended"],
      required: function () {
        return this.category === "foundationalAssessment";
      },
    },
    subCategory: {
      type: String,
      enum: [
        "prerequisites", // ✅ ADD THESE THREE
        "studyHabits",
        "problemSolving",
        "Learning Preferences",
        "Work Style Preferences",
        "Financial & Time Resources",
        "Career Goals & Logistics",
        null,
      ],
      default: null,
    },
    program: {
      type: String,
      enum: [
        "ALL",
        "BSCS",
        "BSIT",
        "BSIS",
        "BSET Electronics Technology",
        "BSET Electrical Technology",
        "ACT - Multimedia & Animation",
        "ACT - Programming",
        "ACT - Networking",
      ],
      required: true,
    },
    scoringRubric: {
      type: Map,
      of: Number,
      default: null,
    },
    correctAnswer: {
      type: String,
      default: null,
      trim: true,
    },
    weight: {
      type: Number,
      default: 1,
      min: 1,
      max: 5,
    },
    options: {
      type: [String],
      default: [],
    },
    helperText: {
      
      type: String,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    order: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model("Question", questionSchema);
