// models/Question.js
const mongoose = require("mongoose");

const questionSchema = new mongoose.Schema(
  {
    _id: {  // ✅ ADD THIS FIELD
      type: String,
      unique: true,
      sparse: true,
    },
    questionText: {
      type: String,
      required: true,
      trim: true,
    },
    category: {
      type: String,
      enum: [
        "foundationalAssessment",  // ✅ ADD THIS
        "academicAptitude",
        "technicalSkills",
        "careerInterest",
        "learningStyle",
        "learningWorkStyle", 
      ],
      required: true,
    },
    subCategory: {
      type: String,
      enum: [
        "prerequisites",  // ✅ ADD THESE THREE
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
        "ALL",  // ✅ ADD THIS for foundational questions
        "BSCS",
        "BSIT",
        "BSIS",
        "BSET Electronics Technology",
        "BSET Electrical Technology",
      ],
      required: true,
    },
    weight: {
      type: Number,
      default: 1,
      min: 1,
      max: 5,
    },
    options: {
      type: [String],
      default: [
        "Strongly Disagree",
        "Disagree",
        "Neutral",
        "Agree",
        "Strongly Agree",
      ],
    },
    helperText: {  // ✅ ADD THIS FIELD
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
  }
);

module.exports = mongoose.model("Question", questionSchema);