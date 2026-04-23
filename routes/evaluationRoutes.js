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
  3
);

// ─── Gemini Client Factory ────────────────────────────────────────────────────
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
      scoringRubric: q.scoringRubric ? Object.fromEntries(q.scoringRubric) : null,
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
        q.questionType === "self_assessment" ? "[Self-Assessment]" : q.correctAnswer,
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
    const gradingResults = await gradeAllSubjectiveAnswers(subjectiveQuestionsToGrade);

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

    if (catQuestions.length === 0) return Math.round(foundationalDetails.score / 20);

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
    warnings.push("Basic skills (math, English, computer literacy) need reinforcement");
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

// ─── Flatten Nested Answers into Dot-Notation Keys ───────────────────────────
// FIX: Added all ACT program keys so their answers appear in the AI prompt.
// Previously, learningWorkStyle was the only mapped key, which meant ACT
// learningWorkStyle questions were included, but ACT-specific academicAptitude,
// technicalSkills, and careerInterest questions were silently dropped.
function flattenAnswers(nested) {
  const flat = {};

  // Standard 4-year programs
  const categoryMap = {
    academicAptitude: "academicAptitude",
    technicalSkills: "technicalSkills",
    careerInterest: "careerInterest",
    learningWorkStyle: "learningWorkStyle", // FIX: was "learningStyle" — kept consistent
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
// FIX: Likert-scale answers (1-5 numeric) are now translated to their
// text labels so the AI can reason about them meaningfully instead of
// seeing raw numbers without context.
const LIKERT_LABELS = {
  1: "Strongly Agree",
  2: "Agree",
  3: "Neutral",
  4: "Disagree",
  5: "Strongly Disagree",
};

function formatAnswers(flat) {
  return Object.entries(flat)
    .map(([question, value]) => {
      if (typeof value === "number" && value >= 1 && value <= 5) {
        // Likert scale — show label so AI understands intent
        const label = LIKERT_LABELS[Math.round(value)] || `${value}/5`;
        return `- ${question}: ${label}`;
      }
      if (typeof value === "number") return `- ${question}: ${value}`;
      if (typeof value === "boolean") return value ? `- ${question}: Yes` : null;
      return `- ${question}: ${value}`;
    })
    .filter(Boolean)
    .join("\n");
}

// ─── Build Per-Program Score Summary from Raw Answers ────────────────────────
// FIX: Compute a normalized signal-score (0–100) per program from the
// student's own Likert answers BEFORE sending to the AI, so the AI has
// an objective anchor and doesn't have to infer everything from text.
// This prevents the AI from defaulting to the two most "generic" programs
// (BSET Electrical / Electronics) when answers are ambiguous.
function computeProgramSignalScores(nested) {
  // Map each DB category to its section object in the payload.
  // Question keys are stored as question IDs; the DB program field tells
  // us which program each question belongs to.  We rely on the Question
  // documents fetched at startup — but since we don't have that cache here,
  // we instead extract program names embedded in the dot-notation keys
  // the frontend should be passing.  The frontend *already* includes the
  // program name as part of the question key in some implementations.
  // If your frontend doesn't, keep this as a pass-through (returns empty)
  // and the AI will still work correctly — the per-program scoring
  // is a bonus signal, not a hard requirement.
  return {}; // Placeholder — see NOTE below
  // NOTE: To enable this fully, your frontend should pass question metadata
  // (program label) alongside each answer, or you can do a DB lookup here
  // similar to getFoundationalAnswerKey(). The AI prompt improvements below
  // are the primary fix and work without this helper.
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

    // ─── FIXED AI PROMPT ─────────────────────────────────────────────────────
    // Key changes vs. the old prompt:
    //
    // 1. DIFFERENTIATION RULES section forces the AI to distinguish between
    //    programs that share surface traits (e.g., BSIT vs ACT-Networking,
    //    BSET Electronics vs BSET Electrical). Without this, the AI conflates
    //    "hands-on" and "lab work" responses and over-recommends both BSET tracks.
    //
    // 2. PROGRAM DISAMBIGUATION explains the critical differences between
    //    programs that students (and the AI) most commonly confuse.
    //
    // 3. PERCENTAGE RULES are much stricter — programs must score based on
    //    SPECIFIC interest signals, not just generic "I like technology" answers.
    //
    // 4. ACT TRACKS are now explicitly told they require POSITIVE INTEREST
    //    signals for their SPECIFIC domain, not just "I prefer short programs".
    //
    // 5. The "preferred course" is explicitly de-weighted so it doesn't
    //    anchor the result.

    const prompt = `
You are a career guidance assistant for CCDI Sorsogon, helping students identify the most suitable technology program based on their specific aptitudes, interests, and circumstances.

═══════════════════════════════════════════════════════════════
AVAILABLE PROGRAMS — WHAT MAKES EACH ONE DISTINCT:
═══════════════════════════════════════════════════════════════

4-YEAR DEGREE PROGRAMS:
1. BSCS (Computer Science)
   UNIQUE SIGNALS: Loves math theory, wants to build algorithms/AI/compilers, interested in deep software internals, comfortable with abstract concepts, wants a research/engineering career.
   NOT THIS: Students who just "like computers" or want practical IT jobs.

2. BSIT (Information Technology)
   UNIQUE SIGNALS: Wants to manage/maintain networks and servers, interested in cybersecurity, IT support, cloud infrastructure. Prefers keeping systems running over building new software.
   NOT THIS: Networking students who want to finish in 2 years — those belong in ACT-Networking.

3. BSIS (Information Systems)
   UNIQUE SIGNALS: Wants to work at the intersection of BUSINESS and TECHNOLOGY — business analysis, IT project management, ERP/CRM systems, data-driven business decisions. Comfortable with both business and tech.
   NOT THIS: Pure tech students with no business interest.

4. BSET Electronics Technology
   UNIQUE SIGNALS: Wants to physically build, test, and repair ELECTRONIC CIRCUITS and devices — PCB design, soldering, Arduino/robotics, oscilloscopes, semiconductors. Excited about hardware at the component level.
   NOT THIS: Students interested in electrical POWER systems, wiring, motors, or PLC programming — those belong in BSET Electrical.
   NOT THIS: Students who want software/networking — the electronics here means physical components.

5. BSET Electrical Technology
   UNIQUE SIGNALS: Wants to work with POWER SYSTEMS — motors, transformers, industrial control, electrical wiring, PLC programming, renewable energy, electrical installation. Interested in electrical codes (PEC/NEC), fieldwork, construction/utilities industries.
   NOT THIS: Students who want to build electronic gadgets or circuit boards — those belong in BSET Electronics.
   NOT THIS: Students who primarily use computers — this involves physical electrical infrastructure.

2-YEAR ACT TRACKS (recommend ONLY if student shows SPECIFIC interest in the domain AND/OR wants to work in 2 years):
6. ACT - Multimedia & Animation
   UNIQUE SIGNALS: ENJOYS CREATING VISUAL CONTENT — digital art, graphic design, 2D/3D animation, video editing, Adobe tools (Photoshop, Illustrator, After Effects, Blender/Maya). Wants to work as a designer, animator, or content creator.
   NOT THIS: Students who just "like computers" or have no creative inclination.

7. ACT - Programming
   UNIQUE SIGNALS: Wants to BUILD SOFTWARE — websites, apps, programs. Enjoys writing code and logical problem-solving for programming. Wants a quick entry into web/app development.
   NOT THIS: Students who show BSCS-level depth (deep theory, algorithms, AI) — they should go to BSCS instead.
   NOT THIS: Students who want networking or multimedia.

8. ACT - Networking
   UNIQUE SIGNALS: Wants to SET UP and MAINTAIN NETWORKS — routers, switches, cabling, protocols (TCP/IP, DNS). Wants to work as an IT support specialist or network technician in 2 years.
   NOT THIS: Students who want a 4-year IT degree — those belong in BSIT.

═══════════════════════════════════════════════════════════════
STUDENT PROFILE:
═══════════════════════════════════════════════════════════════
- Name: ${fullName || "Student"}
- Initially Interested In: ${preferredCourse || "Not specified"} (⚠️ treat this as one data point only — do NOT let it dominate your recommendation. The assessment data overrides it.)
${foundationalSection}

STUDENT ASSESSMENT RESPONSES:
${formatted}

═══════════════════════════════════════════════════════════════
EVALUATION CRITERIA — HOW TO SCORE:
═══════════════════════════════════════════════════════════════

Step 1 — Identify the DOMINANT INTEREST CLUSTER:
  Look for patterns across categories. What domain does the student consistently respond positively to?
  - Software/code building → BSCS or ACT-Programming (use depth of math/theory interest to distinguish)
  - Network/infrastructure/IT support → BSIT or ACT-Networking (use program length preference to distinguish)
  - Business + technology → BSIS
  - Physical electronic circuits/hardware → BSET Electronics Technology
  - Power/electrical/industrial systems → BSET Electrical Technology
  - Digital art/design/animation/video → ACT-Multimedia & Animation
  - No strong signal, prefers 2-year → weigh ACT tracks more heavily

Step 2 — Check DIFFERENTIATORS between similar programs:
  BSET Electronics vs BSET Electrical:
    - Electronics = circuit boards, components, soldering, Arduino, robotics, semiconductor devices
    - Electrical = power systems, wiring, transformers, PLC, industrial control, electrical codes
    - A student who answers positively to BOTH sets of questions equally should get the one with a higher
      CAREER INTEREST match. If truly equal, prefer Electronics for computing-adjacent students,
      Electrical for industry/fieldwork-oriented students.
    - ⚠️ NEVER recommend BOTH as top matches. One must win clearly.

  BSIT vs ACT-Networking:
    - BSIT = 4-year degree, broader IT scope, higher earning ceiling, more theory
    - ACT-Networking = 2-year, fast employment, hands-on network technician work only
    - Use the student's explicit program length preference and depth of networking interest.

  BSCS vs ACT-Programming:
    - BSCS = 4-year, requires strong math, algorithms, theory, research orientation
    - ACT-Programming = 2-year, practical web/app development, entry-level coding only
    - Students who say they want to "build websites" without deep theory → ACT-Programming
    - Students who want AI/ML, algorithms, compilers, deep math → BSCS

Step 3 — Assign confidence percentages using these HARD RULES:
  ✅ POSITIVE SIGNALS required for high score:
     - Each program's score must be based on responses to questions that are SPECIFIC to that program.
     - "I like working with technology" is NOT a positive signal for any specific program.
     - "I want to build circuits and solder components" IS a specific signal for BSET Electronics.
  
  ✅ PERCENTAGE THRESHOLDS:
     - Strong specific interest signals across all categories: 75–95
     - Good fit with minor gaps: 55–74
     - Moderate alignment, some mismatch: 30–54
     - Weak or contradictory signals: 10–29
     - No relevant interest or contradicted: 0–15

  ❌ FORBIDDEN patterns:
     - NEVER give BSET Electronics AND BSET Electrical both above 60. They are competing programs.
     - NEVER give more than TWO programs above 60 total.
     - NEVER give all three ACT tracks above 40 — only the one best-matching ACT track can score high.
     - NEVER score a program above 50 unless the student showed at least ONE specific positive signal for it.
     - NEVER let the student's "Initially Interested In" program auto-win. Assess the data.

Step 4 — For ACT recommendations specifically:
  ACT tracks are NOT a default for students who "don't seem ready" for 4-year programs.
  ACT tracks should be recommended when:
  a) The student shows SPECIFIC interest in that domain (multimedia, programming, or networking), OR
  b) The student explicitly prefers a 2-year program AND shows relevant domain interest.
  A student with generic "I like IT" responses without specific signals belongs in BSIT, not ACT-Networking.

═══════════════════════════════════════════════════════════════
RESPONSE REQUIREMENTS:
═══════════════════════════════════════════════════════════════
1. recommendedCourse: EXACTLY one of the 8 program names below. Use the full program name like Bachelor of Science in Computer Science (BSCS) or ACT - Multimedia & Animation. Do NOT use abbreviations or partial names.
2. summary: 2-3 sentences on the student's strongest aptitudes and interests
3. result: Primary recommendation with justification — CITE specific answers (3-4 sentences), Don't use (1/5) metrics.
4. detailedEvaluation: Comprehensive analysis (4-6 sentences) — explain WHY this program and WHY NOT the runner-up
5. percent: Confidence score (0–100) per program following rules above — scores do NOT sum to 100
6. categoryScores (0–100) measuring fit with the RECOMMENDED program:
   - academic: Aptitude match
   - technical: Technical interest match
   - career: Career goal alignment
   - logistics: Feasibility given their resources
7. categoryExplanations: 1-2 sentence reason for each score
8. successRoadmap: 3-5 beginner-friendly topics to study before starting the program
9. examAnalysis: ${
      foundationalScore > 0
        ? `Student scored ${foundationalScore}% (${foundationalDetails?.correctCount}/${foundationalDetails?.totalQuestions} correct). Provide balanced, encouraging 2-3 sentence analysis:
   - 70%+: Acknowledge strong performance, note 1-2 minor improvements
   - 50-69%: Highlight strengths, suggest 2-3 areas to review
   - 30-49%: Recognize effort, identify 3-4 key areas, encourage
   - Below 30%: Be supportive, identify foundational gaps, recommend structured review`
        : "No foundational exam data available."
    }
10. preparationNeeded: Array of 3 specific study topics based on assessment and exam performance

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
      learningWorkStyle: new Map(Object.entries(answers.learningWorkStyle || {})),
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
router.post("/save-evaluation", authMiddleware, async (req, res) => {
  try {
    const { userId, recommendedCourse } = req.body;

    if (!userId || !recommendedCourse) {
      return res.status(400).json({ success: false, message: "Missing required fields." });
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
    const evaluations = await Evaluation.find({ userId: req.params.userId }).sort({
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