const mongoose = require("mongoose");

const evaluationSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    userName: { type: String, required: true },
    userEmail: { type: String, required: true },

    // AI-generated narrative fields
    evaluation: { type: String, required: true },
    detailedEvaluation: { type: String, required: true },
    recommendations: { type: String },
    summary: { type: String },
    recommendedCourse: { type: String, required: true },

    // Per-program confidence scores from AI (0-100, independent)
    percent: {
      BSCS: { type: Number, default: 0 },
      BSIT: { type: Number, default: 0 },
      BSIS: { type: Number, default: 0 },
      "BSET Electronics Technology": { type: Number, default: 0 },
      "BSET Electrical Technology": { type: Number, default: 0 },
      "ACT - Multimedia & Animation": { type: Number, default: 0 },
      "ACT - Programming": { type: Number, default: 0 },
      "ACT - Networking": { type: Number, default: 0 },
    },

    // Fit scores against the recommended program (0-100)
    categoryScores: {
      academic: { type: Number, default: 0 },
      technical: { type: Number, default: 0 },
      career: { type: Number, default: 0 },
      logistics: { type: Number, default: 0 },
    },

    // Reasoning behind each category score
    categoryExplanations: {
      academicReason: { type: String, default: "" },
      technicalReason: { type: String, default: "" },
      careerReason: { type: String, default: "" },
      logisticsReason: { type: String, default: "" },
    },

    preparationNeeded: { type: [String], default: [] },
    successRoadmap: { type: String, default: "" },
    examAnalysis: { type: String, default: "" },
    prerequisites: { type: String, default: "" },
    weakness: { type: String, default: "" },

    // Raw foundational assessment score (0-100)
    foundationalScore: { type: Number, default: 0 },

    answers: {
      foundationalAssessment: {
        type: mongoose.Schema.Types.Mixed,
        default: {},
      },
      academicAptitude: { type: mongoose.Schema.Types.Mixed, default: {} },
      technicalSkills: { type: mongoose.Schema.Types.Mixed, default: {} },
      careerInterest: { type: mongoose.Schema.Types.Mixed, default: {} },
      learningWorkStyle: { type: mongoose.Schema.Types.Mixed, default: {} },
    },

    submissionDate: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

evaluationSchema.index({ userId: 1, submissionDate: -1 });

const Evaluation = mongoose.model("Evaluation", evaluationSchema);

module.exports = Evaluation;
