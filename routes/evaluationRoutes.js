// routes/evaluationRoutes.js
const express = require("express");
const router = express.Router();
require("dotenv").config();
const { GoogleGenerativeAI } = require("@google/generative-ai");
const Evaluation = require("../models/Evaluation");
const Question = require("../models/Question");
const { authMiddleware } = require("../utils/authMiddleware");

// ─── API Key Rotator ──────────────────────────────────────────────────────────
class ApiKeyRotator {
  constructor(apiKeys, requestsPerKey = 3) {
    this.apiKeys = apiKeys.filter(Boolean);
    this.requestsPerKey = requestsPerKey;
    this.requestCount = 0;
    if (this.apiKeys.length === 0) {
      throw new Error("No valid Gemini API keys provided in environment.");
    }
  }
  getCurrentKey() {
    const keyIndex =
      Math.floor(this.requestCount / this.requestsPerKey) % this.apiKeys.length;
    return this.apiKeys[keyIndex];
  }
  next() {
    const key = this.getCurrentKey();
    this.requestCount++;
    return key;
  }
}

const rotator = new ApiKeyRotator(
  [
    process.env.GEMINI_API_KEY_1,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GEMINI_API_KEY_4,
    process.env.GEMINI_API_KEY_5,
    process.env.GEMINI_API_KEY_6,
    process.env.GEMINI_API_KEY_7,
  ],
  3,
);

// ─── Gemini Client Factory ────────────────────────────────────────────────────
function createGeminiModel(
  modelName = "gemini-3-flash-preview",
  useJson = true,
) {
  const apiKey = rotator.next();
  const genAI = new GoogleGenerativeAI(apiKey);
  return genAI.getGenerativeModel({
    model: modelName,
    generationConfig: useJson ? { responseMimeType: "application/json" } : {},
  });
}

// ─── Question Text → Program Cache ───────────────────────────────────────────
// The frontend stores answers using questionText as the key (not MongoDB _id).
// This cache maps questionText → program so formatAnswers() can group every
// answer under its correct program label before sending to the AI.
let textToProgramCache = null;

async function getTextToProgramMap() {
  if (textToProgramCache) return textToProgramCache;
  const questions = await Question.find({ isActive: true }).lean();
  textToProgramCache = {};
  questions.forEach((q) => {
    if (q.category !== "foundationalAssessment" && q.questionText) {
      textToProgramCache[q.questionText.trim()] = q.program;
    }
  });
  return textToProgramCache;
}

// ─── Fetch Active Foundational Questions ─────────────────────────────────────
async function getFoundationalAnswerKey() {
  try {
    const questions = await Question.find({
      category: "foundationalAssessment",
      isActive: true,
    }).sort({ order: 1 });

    return questions.map((q) => ({
      id: q._id.toString(),
      text: q.questionText,
      questionType: q.questionType,
      correctAnswer: q.correctAnswer || "",
      scoringRubric: q.scoringRubric
        ? Object.fromEntries(q.scoringRubric)
        : null,
      subCategory: q.subCategory || "general",
      weight: q.weight || 1,
      options: q.options || [],
    }));
  } catch (error) {
    console.error("Error fetching answer key:", error);
    return [];
  }
}

// ─── Batch-Grade All Open-Ended Questions via Gemini ─────────────────────────
async function gradeAllSubjectiveAnswers(subjectiveQuestions) {
  if (subjectiveQuestions.length === 0) return [];

  const questionsFormatted = subjectiveQuestions
    .map(
      (q, idx) => `
QUESTION ${idx + 1}:
Question Text: ${q.questionText}
Expected Answer: ${q.correctAnswer}
Student's Answer: ${q.studentAnswer}
Max Points: ${q.weight}`,
    )
    .join("\n---\n");

  const prompt = `You are grading ${subjectiveQuestions.length} open-ended assessment questions.

For each question, evaluate the student's answer and award points based on understanding:
- Full points: clear understanding of the concept
- 75%: mostly correct with minor gaps
- 50%: partial understanding
- 25%: minimal understanding or effort
- 0%: wrong, nonsensical, or no understanding

${questionsFormatted}

Respond ONLY with a valid JSON array (one object per question, in order):
[
  {
    "questionIndex": 0,
    "pointsAwarded": number,
    "percentageAwarded": number,
    "reasoning": "1-2 sentence explanation"
  }
]`;

  try {
    const model = createGeminiModel();
    const aiResponse = await model.generateContent(prompt);
    return JSON.parse(aiResponse.response.text());
  } catch (error) {
    console.error("Batched AI grading error:", error);
    return subjectiveQuestions.map((_, idx) => ({
      questionIndex: idx,
      pointsAwarded: subjectiveQuestions[idx].weight * 0.5,
      percentageAwarded: 50,
      reasoning:
        "AI grading unavailable — partial credit awarded automatically.",
    }));
  }
}

// ─── Grade Foundational Answers by Question Type ─────────────────────────────
async function calculateFoundationalScore(studentAnswers) {
  const answerKey = await getFoundationalAnswerKey();

  if (answerKey.length === 0) {
    return {
      score: 0,
      earnedPoints: 0,
      totalPossible: 0,
      correctCount: 0,
      totalQuestions: 0,
      results: [],
      wrongAnswers: [],
      subjectiveGradingDetails: [],
    };
  }

  let totalEarnedPoints = 0;
  let totalPossiblePoints = 0;
  let correctCount = 0;
  const results = [];
  const wrongAnswers = [];
  const subjectiveQuestionsToGrade = [];

  answerKey.forEach((q) => {
    const studentAnswer = studentAnswers[q.id];
    totalPossiblePoints += q.weight;

    let earnedPoints = 0;
    let isCorrect = false;
    let gradingReasoning = "";

    if (q.questionType === "multiple_choice") {
      if (!studentAnswer) {
        gradingReasoning = "Not answered";
      } else {
        const match =
          String(studentAnswer).trim().toLowerCase() ===
          String(q.correctAnswer).trim().toLowerCase();
        if (match) {
          earnedPoints = q.weight;
          isCorrect = true;
          correctCount++;
          gradingReasoning = "Correct";
        } else {
          gradingReasoning = `Incorrect. Expected: "${q.correctAnswer}"`;
          wrongAnswers.push({
            question: q.text,
            studentAnswer,
            correctAnswer: q.correctAnswer,
            subCategory: q.subCategory,
          });
        }
      }
    } else if (q.questionType === "self_assessment") {
      if (!studentAnswer?.trim()) {
        gradingReasoning = "Not answered";
      } else if (q.scoringRubric) {
        const multiplier = q.scoringRubric[studentAnswer];
        if (multiplier !== undefined) {
          earnedPoints = q.weight * multiplier;
          isCorrect = multiplier >= 0.75;
          gradingReasoning = `Self-assessment: ${Math.round(multiplier * 100)}% proficiency`;
          if (multiplier < 0.5) {
            wrongAnswers.push({
              question: q.text,
              studentAnswer,
              correctAnswer: "[Self-assessment: Needs improvement]",
              subCategory: q.subCategory,
            });
          }
        } else {
          earnedPoints = q.weight * 0.25;
          gradingReasoning = "Self-assessment: Answer not in scoring rubric";
        }
      } else {
        earnedPoints = q.weight * 0.5;
        gradingReasoning =
          "Self-assessment: Partial credit (no rubric defined)";
      }
      if (isCorrect) correctCount++;
    } else if (q.questionType === "open_ended") {
      if (!studentAnswer || String(studentAnswer).trim().length < 5) {
        gradingReasoning = "No substantial answer provided";
      } else {
        subjectiveQuestionsToGrade.push({
          questionId: q.id,
          questionText: q.text,
          correctAnswer: q.correctAnswer,
          studentAnswer,
          weight: q.weight,
          subCategory: q.subCategory,
        });
        return;
      }
    } else {
      gradingReasoning = "Unknown question type — no credit given";
    }

    totalEarnedPoints += earnedPoints;
    results.push({
      questionId: q.id,
      questionText: q.text,
      studentAnswer: studentAnswer || "Not Answered",
      correctAnswer:
        q.questionType === "self_assessment"
          ? "[Self-Assessment]"
          : q.correctAnswer,
      isCorrect,
      weight: q.weight,
      earnedPoints,
      maxPoints: q.weight,
      gradingReasoning,
      isSubjective: q.questionType !== "multiple_choice",
      subCategory: q.subCategory,
    });
  });

  let subjectiveGradingDetails = [];

  if (subjectiveQuestionsToGrade.length > 0) {
    const gradingResults = await gradeAllSubjectiveAnswers(
      subjectiveQuestionsToGrade,
    );
    gradingResults.forEach((grading) => {
      const q = subjectiveQuestionsToGrade[grading.questionIndex];
      const earnedPoints = Math.min(grading.pointsAwarded, q.weight);
      const isCorrect = grading.percentageAwarded >= 75;

      if (isCorrect) {
        correctCount++;
      } else {
        wrongAnswers.push({
          question: q.questionText,
          studentAnswer: q.studentAnswer,
          correctAnswer: `[Expected: ${q.correctAnswer}]`,
          subCategory: q.subCategory,
          aiReasoning: grading.reasoning,
        });
      }

      totalEarnedPoints += earnedPoints;
      results.push({
        questionId: q.questionId,
        questionText: q.questionText,
        studentAnswer: q.studentAnswer,
        correctAnswer: "[Open-ended - AI Graded]",
        isCorrect,
        weight: q.weight,
        earnedPoints,
        maxPoints: q.weight,
        gradingReasoning: grading.reasoning,
        percentageAwarded: grading.percentageAwarded,
        isSubjective: true,
        subCategory: q.subCategory,
      });

      subjectiveGradingDetails.push({
        question: q.questionText,
        studentAnswer: q.studentAnswer,
        pointsAwarded: earnedPoints,
        maxPoints: q.weight,
        percentage: grading.percentageAwarded,
        reasoning: grading.reasoning,
      });
    });
  }

  const scorePercent =
    totalPossiblePoints > 0
      ? Math.round((totalEarnedPoints / totalPossiblePoints) * 100)
      : 0;

  return {
    score: scorePercent,
    earnedPoints: totalEarnedPoints,
    totalPossible: totalPossiblePoints,
    correctCount,
    totalQuestions: answerKey.length,
    results,
    wrongAnswers,
    subjectiveGradingDetails,
  };
}

// ─── Derive Per-Subcategory Readiness Scores (0–5) ───────────────────────────
async function analyzePrerequisites(foundationalDetails) {
  if (!foundationalDetails) return null;

  const results = foundationalDetails.results || [];

  const getCatScore = (targetSubCategories) => {
    const targets = Array.isArray(targetSubCategories)
      ? targetSubCategories
      : [targetSubCategories];
    const catQuestions = results.filter((r) => targets.includes(r.subCategory));
    if (catQuestions.length === 0)
      return Math.round(foundationalDetails.score / 20);
    const totalPossibleWeight = catQuestions.reduce(
      (sum, q) => sum + (q.weight || 1),
      0,
    );
    const totalEarnedWeight = catQuestions.reduce(
      (sum, q) => sum + (q.earnedPoints || 0),
      0,
    );
    return Math.round((totalEarnedWeight / totalPossibleWeight) * 5);
  };

  const prereqScore = getCatScore("prerequisites");
  const studyScore = getCatScore("studyHabits");
  const logicScore = getCatScore("problemSolving");
  const overallScore = Math.round((prereqScore + studyScore + logicScore) / 3);

  const warnings = [];
  const recommendations = [];

  if (prereqScore < 3) {
    warnings.push(
      "Basic skills (math, English, computer literacy) need reinforcement",
    );
    recommendations.push("Practice basic math, English, and computer skills");
  }
  if (studyScore < 3) {
    warnings.push("Study habits and time management need improvement");
    recommendations.push("Develop better study habits and time management");
  }
  if (logicScore < 3) {
    warnings.push("Problem-solving and logical thinking need practice");
    recommendations.push("Work on logic puzzles and problem-solving exercises");
  }
  if (foundationalDetails.score < 50) {
    warnings.push("Overall foundational readiness is low");
  }

  return {
    summary:
      foundationalDetails.score > 70
        ? "Student shows strong foundational readiness for technical programs."
        : "Student shows potential but may require additional foundational support.",
    prerequisites: prereqScore,
    studyHabits: studyScore,
    problemSolving: logicScore,
    overallScore,
    warnings,
    recommendations:
      recommendations.length > 0
        ? recommendations
        : ["Maintain current study habits and continue practicing"],
  };
}

// ─── Likert Label Map ─────────────────────────────────────────────────────────
const LIKERT_LABELS = {
  1: "Strongly Agree",
  2: "Agree",
  3: "Neutral",
  4: "Disagree",
  5: "Strongly Disagree",
};

// ─── Format Answers Grouped by Program ───────────────────────────────────────
// The frontend sends answers with questionText as the key. We look up each
// question text in our DB cache to find which program it belongs to, then
// group all answers under that program header.
//
// What the AI used to see (broken):
//   - academicAptitude.I can see both the big picture...: 4
//   - academicAptitude.I want to work with power systems...: 4
//   (no program label — AI cannot distinguish signal from noise)
//
// What the AI now sees (fixed):
//   [BSIS]
//     Agree: I can see both the big picture and manage small details at the same time.
//     Strongly Agree: I'm interested in roles like business analyst, data analyst, or IT consultant.
//   [BSET Electrical Technology]
//     Agree: I want to work with power systems, electrical infrastructure, or energy distribution.
//     Strongly Disagree: I'm comfortable with math formulas and solving equations.
//
// This is why Sonny was incorrectly recommended BSIS — the AI saw his Strongly
// Agree on the business analyst question but couldn't see that he had 7 Agrees
// on BSET Electrical questions vs 6 on BSIS, and couldn't see his Strongly
// Disagree on math (a critical BSET Electrical weakness) in context.
async function formatAnswers(nested, textToProgram) {
  const byProgram = {};

  const PROGRAM_ORDER = [
    "BSCS",
    "BSIT",
    "BSIS",
    "BSET Electronics Technology",
    "BSET Electrical Technology",
    "ACT - Multimedia & Animation",
    "ACT - Programming",
    "ACT - Networking",
  ];

  const categories = [
    "academicAptitude",
    "technicalSkills",
    "careerInterest",
    "learningWorkStyle",
  ];

  categories.forEach((category) => {
    const section = nested[category];
    if (!section) return;

    Object.entries(section).forEach(([questionText, value]) => {
      const program = textToProgram[questionText.trim()];
      if (!program) return; // foundational or unrecognized — skip

      if (!byProgram[program]) byProgram[program] = [];

      let label;
      if (typeof value === "boolean") {
        label = value ? "Yes" : "No";
      } else if (typeof value === "number" && value >= 1 && value <= 5) {
        label = LIKERT_LABELS[Math.round(value)];
      } else {
        label = String(value);
      }

      byProgram[program].push(`  ${label}: ${questionText}`);
    });
  });

  const lines = [];
  PROGRAM_ORDER.forEach((prog) => {
    if (byProgram[prog] && byProgram[prog].length > 0) {
      lines.push(`\n[${prog}]`);
      byProgram[prog].forEach((l) => lines.push(l));
    }
  });

  return lines.join("\n");
}

// ─── POST /evaluate-assessment ────────────────────────────────────────────────
router.post("/evaluate-assessment", authMiddleware, async (req, res) => {
  try {
    const { userId, fullName, email, preferredCourse, answers, programScores } =
      req.body;

    if (!userId || !answers) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    if (req.user.userId.toString() !== userId.toString()) {
      return res.status(403).json({ success: false, message: "Unauthorized." });
    }

    const textToProgram = await getTextToProgramMap();
    const formatted = await formatAnswers(answers, textToProgram);

    let foundationalSection = "";
    let prereqAnalysis = null;
    let foundationalScore = 0;
    let weaknesses = [];
    let foundationalDetails = null;

    if (
      answers.foundationalAssessment &&
      Object.keys(answers.foundationalAssessment).length > 0
    ) {
      foundationalDetails = await calculateFoundationalScore(
        answers.foundationalAssessment,
      );
      prereqAnalysis = await analyzePrerequisites(foundationalDetails);
      foundationalScore = foundationalDetails.score;
      weaknesses = foundationalDetails.wrongAnswers;

      foundationalSection = `
FOUNDATIONAL ASSESSMENT:
- Score: ${foundationalScore}% (${foundationalDetails.correctCount}/${foundationalDetails.totalQuestions} correct)
- Points Earned: ${foundationalDetails.earnedPoints}/${foundationalDetails.totalPossible}
- Prerequisites (Math, English, Computer): ${prereqAnalysis.prerequisites}/5
- Study Habits & Time Management: ${prereqAnalysis.studyHabits}/5
- Problem Solving & Logic: ${prereqAnalysis.problemSolving}/5
- Overall Readiness: ${prereqAnalysis.overallScore}/5`;

      if (foundationalDetails.subjectiveGradingDetails.length > 0) {
        foundationalSection += `\nOPEN-ENDED QUESTIONS GRADED: ${foundationalDetails.subjectiveGradingDetails.length}\n`;
        foundationalDetails.subjectiveGradingDetails.forEach((detail, idx) => {
          foundationalSection += `  ${idx + 1}. ${detail.question.substring(0, 50)}... - ${detail.percentage}% (${detail.reasoning})\n`;
        });
      }
    }

    const prompt = `
You are a career guidance assistant for CCDI Sorsogon. Recommend the single best-fit technology program for this student.

═══════════════════════════════════════════════════════════════
PROGRAMS — UNIQUE IDENTITY OF EACH:
═══════════════════════════════════════════════════════════════

4-YEAR DEGREES:
1. BSCS — Deep software theory, algorithms, AI/ML, heavy math. Requires loving abstract problem-solving.
2. BSIT — Managing IT infrastructure: networks, servers, cybersecurity. Keeping systems running, not building software.
3. BSIS — Business + technology bridge: business analysis, ERP/CRM, IT project management. Must want BOTH business AND tech.
4. BSET Electronics Technology — Physical circuits: PCB design, soldering, Arduino, oscilloscopes. Component-level hardware.
5. BSET Electrical Technology — Power systems: motors, transformers, industrial wiring, PLC programming, fieldwork.

2-YEAR ACT TRACKS:
6. ACT - Multimedia & Animation — Digital art, graphic design, 2D/3D animation, video editing, Adobe tools.
7. ACT - Programming — Web/app development, writing code, building programs. Entry-level, no deep theory.
8. ACT - Networking — Setting up/maintaining networks, routers/switches, IT support. Fast employment focus.

═══════════════════════════════════════════════════════════════
STUDENT PROFILE:
═══════════════════════════════════════════════════════════════
Name: ${fullName || "Student"}
Initially Interested In: ${preferredCourse || "Not specified"} ⚠️ This is just one data point. The answers below override it.
${foundationalSection}

═══════════════════════════════════════════════════════════════
STUDENT ANSWERS — GROUPED BY PROGRAM:
═══════════════════════════════════════════════════════════════
${formatted}

═══════════════════════════════════════════════════════════════
HOW TO SCORE:
═══════════════════════════════════════════════════════════════

Step 1 — For EACH program block above, count:
  - How many Agree / Strongly Agree answers
  - How many Disagree / Strongly Disagree answers
  - The average sentiment across all questions in that block

Step 2 — A program's confidence score must reflect its own block:
  - Mostly Agree/Strongly Agree across all 4 categories → 70–95
  - Mixed with more Agrees than Disagrees → 45–69
  - Mostly Neutral → 25–44
  - Mostly Disagree/Strongly Disagree → 0–24

Step 3 — HARD RULES:
  ❌ NEVER score a program above 50 if its block has more Disagrees than Agrees
  ❌ NEVER give BSET Electronics and BSET Electrical both above 60 — they are competing paths
  ❌ NEVER give more than 2 programs a score above 60
  ❌ NEVER give all 3 ACT tracks above 40 — only the best-fit ACT track scores high
  ❌ NEVER let the student's stated preference override what the answer blocks show
  ✅ A single Strongly Agree on one question does NOT override a pattern of Disagrees in the same block

Step 4 — Pick the program with the highest justified score as recommendedCourse.

═══════════════════════════════════════════════════════════════
RESPOND with valid JSON only (no markdown):
═══════════════════════════════════════════════════════════════
{
  "summary": "2-3 sentences on the student's strongest aptitudes and interests",
  "result": "3-4 sentences — primary recommendation citing specific answers from the grouped blocks above. Do not use numeric scores like (4/5).",
  "detailedEvaluation": "4-6 sentences — why this program and why not the runner-up",
  "recommendations": "string",
  "recommendedCourse": "BSCS|BSIT|BSIS|BSET Electronics Technology|BSET Electrical Technology|ACT - Multimedia & Animation|ACT - Programming|ACT - Networking",
  "percent": {
    "BSCS": number,
    "BSIT": number,
    "BSIS": number,
    "BSET Electronics Technology": number,
    "BSET Electrical Technology": number,
    "ACT - Multimedia & Animation": number,
    "ACT - Programming": number,
    "ACT - Networking": number
  },
  "categoryScores": {
    "academic": number,
    "technical": number,
    "career": number,
    "logistics": number
  },
  "categoryExplanations": {
    "academicReason": "string",
    "technicalReason": "string",
    "careerReason": "string",
    "logisticsReason": "string"
  },
  "successRoadmap": "3-5 beginner-friendly topics to study before starting the program",
  "examAnalysis": "${
    foundationalScore > 0
      ? `Student scored ${foundationalScore}% (${foundationalDetails?.correctCount}/${foundationalDetails?.totalQuestions} correct). Write 2-3 encouraging sentences. 70%+=strong performance; 50-69%=highlight strengths+suggest review; 30-49%=recognize effort+identify gaps; below 30%=supportive+structured review needed.`
      : "No foundational exam data available."
  }",
  "preparationNeeded": ["topic 1", "topic 2", "topic 3"]
}`;

    const model = createGeminiModel("gemini-3-flash-preview");
    const aiResponse = await model.generateContent(prompt);
    const parsed = JSON.parse(aiResponse.response.text());

    const answersForDb = {
      foundationalAssessment: answers.foundationalAssessment
        ? new Map(Object.entries(answers.foundationalAssessment))
        : new Map(),
      academicAptitude: new Map(Object.entries(answers.academicAptitude || {})),
      technicalSkills: new Map(Object.entries(answers.technicalSkills || {})),
      careerInterest: new Map(Object.entries(answers.careerInterest || {})),
      learningWorkStyle: new Map(
        Object.entries(answers.learningWorkStyle || {}),
      ),
    };

    const evaluationDoc = new Evaluation({
      userId,
      userName: fullName,
      userEmail: email,
      userAddress: req.body.address || "", 
      userSchool: req.body.school || "",
      evaluation: parsed.result,
      detailedEvaluation: parsed.detailedEvaluation,
      recommendations: parsed.recommendations,
      percent: parsed.percent,
      recommendedCourse: parsed.recommendedCourse,
      categoryScores: parsed.categoryScores,
      categoryExplanations: parsed.categoryExplanations,
      submissionDate: new Date(),
      examAnalysis: parsed.examAnalysis,
      successRoadmap: parsed.successRoadmap,
      preparationNeeded: parsed.preparationNeeded,
      foundationalScore,
      answers: answersForDb,
    });

    await evaluationDoc.save();

    res.json({
      success: true,
      summary: parsed.summary,
      evaluation: parsed.result,
      detailedEvaluation: parsed.detailedEvaluation,
      recommendations: parsed.recommendations,
      recommendedProgram: parsed.recommendedCourse,
      user: {
        _id: userId,
        name: fullName,
        email,
        address: req.body.address || "",
        school: req.body.school || "",
        preferredCourse: preferredCourse || "Undecided",
      },
      percent: parsed.percent,
      programScores: programScores || {},
      submissionDate: new Date().toISOString(),
      answers,
      categoryExplanations: parsed.categoryExplanations,
      categoryScores: parsed.categoryScores,
      preparationNeeded: parsed.preparationNeeded,
      evaluationId: evaluationDoc._id,
      successRoadmap: parsed.successRoadmap,
      foundationalScore,
      weaknesses,
      prereqAnalysis,
      examAnalysis: parsed.examAnalysis,
      foundationalDetails,
    });
  } catch (error) {
    console.error("Evaluation error:", error);
    res.status(500).json({ error: "Failed", message: error.message });
  }
});

// ─── POST /save-evaluation ────────────────────────────────────────────────────
router.post("/save-evaluation", authMiddleware, async (req, res) => {
  try {
    const { userId, recommendedCourse } = req.body;

    if (!userId || !recommendedCourse) {
      return res
        .status(400)
        .json({ success: false, message: "Missing required fields." });
    }

    if (req.user.userId.toString() !== userId) {
      return res.status(403).json({ success: false, message: "Unauthorized." });
    }

    const evaluationDoc = new Evaluation(req.body);
    await evaluationDoc.save();
    res.status(201).json({ success: true, evaluationId: evaluationDoc._id });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ─── GET /get-evaluations/:userId ─────────────────────────────────────────────
router.get("/get-evaluations/:userId", authMiddleware, async (req, res) => {
  try {
    const evaluations = await Evaluation.find({
      userId: req.params.userId,
    }).sort({
      submissionDate: -1,
    });
    res.status(200).json({
      success: true,
      count: evaluations.length,
      data: evaluations,
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
