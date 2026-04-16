// routes/evaluationRoutes.js
const express = require("express");
const router = express.Router();
require("dotenv").config();
const { GoogleGenerativeAI } = require("@google/generative-ai");
const Evaluation = require("../models/Evaluation");
const Question = require("../models/Question");
const { authMiddleware } = require("../utils/authMiddleware");

// ─── API Key Rotator ──────────────────────────────────────────────────────────
// Rotates through multiple Gemini API keys every `requestsPerKey` calls.
// Lives at module scope so the counter persists across all requests.
class ApiKeyRotator {
  constructor(apiKeys, requestsPerKey = 3) {
    this.apiKeys = apiKeys.filter(Boolean); // drop undefined keys
    this.requestsPerKey = requestsPerKey;
    this.requestCount = 0;

    if (this.apiKeys.length === 0) {
      throw new Error("No valid Gemini API keys provided in environment.");
    }
  }

  getCurrentKey() {
    const keyIndex =
      Math.floor(this.requestCount / this.requestsPerKey) %
      this.apiKeys.length;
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
  ],
  3 // rotate every 3 requests
);

// ─── Gemini Client Factory ────────────────────────────────────────────────────
// Gemini bakes the API key into GoogleGenerativeAI() at construction time,
// so we must build a fresh client each time we want a different key.
function createGeminiModel(modelName = "gemini-3-flash-preview", useJson = true) {
  const apiKey = rotator.next();
  const genAI = new GoogleGenerativeAI(apiKey);
  return genAI.getGenerativeModel({
    model: modelName,
    generationConfig: useJson ? { responseMimeType: "application/json" } : {},
  });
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
Max Points: ${q.weight}`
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
    // Fallback: award 50% partial credit if AI is unavailable
    return subjectiveQuestions.map((_, idx) => ({
      questionIndex: idx,
      pointsAwarded: subjectiveQuestions[idx].weight * 0.5,
      percentageAwarded: 50,
      reasoning: "AI grading unavailable — partial credit awarded automatically.",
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
        gradingReasoning = "Self-assessment: Partial credit (no rubric defined)";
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
        return; // Defer — added to results after AI grading below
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

  // ── Process open-ended questions via batched AI grading ───────────────────
  let subjectiveGradingDetails = [];

  if (subjectiveQuestionsToGrade.length > 0) {
    const gradingResults = await gradeAllSubjectiveAnswers(
      subjectiveQuestionsToGrade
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

    const catQuestions = results.filter((r) =>
      targets.includes(r.subCategory)
    );

    if (catQuestions.length === 0)
      return Math.round(foundationalDetails.score / 20);

    const totalPossibleWeight = catQuestions.reduce(
      (sum, q) => sum + (q.weight || 1),
      0
    );
    const totalEarnedWeight = catQuestions.reduce(
      (sum, q) => sum + (q.earnedPoints || 0),
      0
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
      "Basic skills (math, English, computer literacy) need reinforcement"
    );
    recommendations.push("Practice basic math, English, and computer skills");
  }
  if (studyScore < 3) {
    warnings.push("Study habits and time management need improvement");
    recommendations.push("Develop better study habits and time management");
  }
  if (logicScore < 3) {
    warnings.push("Problem-solving and logical thinking need practice");
    recommendations.push(
      "Work on logic puzzles and problem-solving exercises"
    );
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

// ─── Flatten Nested Answers into Dot-Notation Keys ───────────────────────────
function flattenAnswers(nested) {
  const flat = {};
  const categoryMap = {
    academicAptitude: "academicAptitude",
    technicalSkills: "technicalSkills",
    careerInterest: "careerInterest",
    learningWorkStyle: "learningStyle",
  };

  Object.entries(categoryMap).forEach(([key, label]) => {
    if (nested[key]) {
      Object.entries(nested[key]).forEach(([q, v]) => {
        flat[`${label}.${q}`] = v;
      });
    }
  });

  return flat;
}

// ─── Format Flattened Answers for AI Prompt ───────────────────────────────────
function formatAnswers(flat) {
  return Object.entries(flat)
    .map(([question, value]) => {
      if (typeof value === "number") return `- ${question}: ${value}/5`;
      if (typeof value === "boolean")
        return value ? `- ${question}: Yes` : null;
      return `- ${question}: ${value}`;
    })
    .filter(Boolean)
    .join("\n");
}

// ─── POST /evaluate-assessment ────────────────────────────────────────────────
// Main evaluation endpoint: grades assessment, runs AI analysis, persists result.
router.post("/evaluate-assessment", authMiddleware, async (req, res) => {
  try {
    const {
      userId,
      fullName,
      email,
      preferredCourse,
      answers,
      programScores,
    } = req.body;

    if (!userId || !answers) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    if (req.user.userId.toString() !== userId.toString()) {
      return res
        .status(403)
        .json({ success: false, message: "Unauthorized." });
    }

    const flatAnswers = flattenAnswers(answers);
    const formatted = formatAnswers(flatAnswers);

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
        answers.foundationalAssessment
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
You are a career guidance assistant for CCDI Sorsogon, helping students identify the most suitable technology program based on their aptitudes, interests, and circumstances.

AVAILABLE PROGRAMS:
1. BSCS (Computer Science) — Software development, algorithms, theoretical computing, and mathematics. Careers: software engineer, AI/ML engineer, research engineer.
2. BSIT (Information Technology) — IT infrastructure, networking, system administration, and cybersecurity. Careers: network admin, IT support, security analyst.
3. BSIS (Information Systems) — Business and technology bridge: data analysis, systems analysis, IT project management. Careers: business analyst, IT consultant.
4. BSET Electronics Technology — Electronic systems, circuits, microcontrollers, robotics, automation, embedded systems. Careers: electronics technician, design engineer.
5. BSET Electrical Technology — Power systems, motors, transformers, industrial control, PLC programming, electrical installation. Careers: electrical technician, industrial engineer.
6. ACT - Multimedia & Animation — 2-year track focusing on digital graphics, 2D/3D animation, video editing, and visual content creation. Careers: graphic designer, animator, video editor, content creator.
7. ACT - Programming — 2-year track focusing on web development, basic software development, and application building. Careers: junior web developer, junior programmer, freelance developer.
8. ACT - Networking — 2-year track focusing on network setup, maintenance, IT support, and basic cybersecurity. Careers: IT support technician, network technician, helpdesk specialist.

STUDENT PROFILE:
- Name: ${fullName || "Student"}
- Initially Interested In: ${preferredCourse || "Not specified"}
${foundationalSection}

STUDENT ASSESSMENT RESPONSES:
${formatted}

EVALUATION CRITERIA:
Analyze responses across:
- Academic Aptitude: Math skills, theoretical vs. practical preference, learning style
- Technical Interests: Software vs. hardware, systems vs. applications, creative vs. analytical
- Career Goals: Desired work environment, job type, industry preferences, timeline (2-year vs 4-year)
- Logistics & Resources: Financial capacity, time availability, equipment access, physical requirements

RESPONSE REQUIREMENTS:
1. recommendedCourse: EXACTLY one of: "BSCS", "BSIT", "BSIS", "BSET Electronics Technology", "BSET Electrical Technology", "ACT - Multimedia & Animation", "ACT - Programming", "ACT - Networking"
2. summary: 2-3 sentences on the student's strongest aptitudes and interests
3. result: Primary recommendation with justification (3-4 sentences)
4. detailedEvaluation: Comprehensive analysis covering all aspects (4-6 sentences)
5. percent: Absolute confidence score (0-100) per program — scores do NOT need to sum to 100:
   - Top match: 70-95
   - Moderate fit: 30-60
   - Weak match: 0-25
6. categoryScores (0-100) measuring fit with the RECOMMENDED program:
   - academic: Aptitude match
   - technical: Technical interest match
   - career: Career goal alignment
   - logistics: Feasibility given their resources
7. categoryExplanations: 1-2 sentence reason for each score:
   - academicReason, technicalReason, careerReason, logisticsReason
8. successRoadmap: 3-5 beginner-friendly topics to study before starting the program
9. examAnalysis: ${
      foundationalScore > 0
        ? `Student scored ${foundationalScore}% (${foundationalDetails?.correctCount}/${foundationalDetails?.totalQuestions} correct). Provide a balanced, encouraging 2-3 sentence analysis:
   - 70%+: Acknowledge strong performance, note 1-2 minor improvements
   - 50-69%: Highlight strengths, suggest 2-3 areas to review
   - 30-49%: Recognize effort, identify 3-4 key areas, encourage
   - Below 30%: Be supportive, identify foundational gaps, recommend structured review`
        : "No foundational exam data available."
    }
10. preparationNeeded: Array of 3 specific study topics based on assessment and exam performance

IMPORTANT GUIDELINES:
- Base recommendation on assessment data, not initial preference
- For ACT tracks: recommend the specific track that best matches the student's creative, technical, or infrastructure interests
- Students preferring 2-year programs, early employment, or who show creative/practical over theoretical aptitude are strong ACT candidates
- Be specific and personalized — reference actual answers in explanations
- Keep tone positive and actionable

CRITICAL RULES FOR PERCENTAGES:
- Extreme alignment with one program → top score MUST be 85-95
- Never give >60% to more than two programs
- Programs with no relevant skills/interests → ≤15
- The three ACT tracks are mutually exclusive — only the best-fit ACT track should score high; the other two should be ≤20

Respond ONLY with valid JSON (no markdown, no explanation):
{
  "summary": "string",
  "result": "string",
  "detailedEvaluation": "string",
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
  "successRoadmap": "string",
  "examAnalysis": "string",
  "preparationNeeded": ["topic 1", "topic 2", "topic 3"]
}`;

    const model = createGeminiModel("gemini-2.5-flash-preview-04-17");
    const aiResponse = await model.generateContent(prompt);
    const parsed = JSON.parse(aiResponse.response.text());

    const answersForDb = {
      foundationalAssessment: answers.foundationalAssessment
        ? new Map(Object.entries(answers.foundationalAssessment))
        : new Map(),
      academicAptitude: new Map(
        Object.entries(answers.academicAptitude || {})
      ),
      technicalSkills: new Map(Object.entries(answers.technicalSkills || {})),
      careerInterest: new Map(Object.entries(answers.careerInterest || {})),
      learningWorkStyle: new Map(
        Object.entries(answers.learningWorkStyle || {})
      ),
    };

    const evaluationDoc = new Evaluation({
      userId,
      userName: fullName,
      userEmail: email,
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
      user: { _id: userId, name: fullName, email },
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
// Save a pre-built evaluation payload directly (no AI call).
router.post("/save-evaluation", authMiddleware, async (req, res) => {
  try {
    const { userId, recommendedCourse } = req.body;

    if (!userId || !recommendedCourse) {
      return res
        .status(400)
        .json({ success: false, message: "Missing required fields." });
    }

    if (req.user.userId.toString() !== userId) {
      return res
        .status(403)
        .json({ success: false, message: "Unauthorized." });
    }

    const evaluationDoc = new Evaluation(req.body);
    await evaluationDoc.save();
    res.status(201).json({ success: true, evaluationId: evaluationDoc._id });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ─── GET /get-evaluations/:userId ─────────────────────────────────────────────
// Retrieve all evaluations for a given user, newest first.
router.get("/get-evaluations/:userId", authMiddleware, async (req, res) => {
  try {
    const evaluations = await Evaluation.find({
      userId: req.params.userId,
    }).sort({ submissionDate: -1 });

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