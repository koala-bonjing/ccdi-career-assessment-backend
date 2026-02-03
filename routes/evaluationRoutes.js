const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
require("dotenv").config();
const { GoogleGenerativeAI } = require("@google/generative-ai");
const Evaluation = require("../models/Evaluation");
const Question = require("../models/Question");

const genAI = new GoogleGenerativeAI(process.env.VITE_GEMINI_API_KEY);

// ✅ FETCH ANSWER KEY FROM DATABASE
async function getFoundationalAnswerKey() {
  try {
    const questions = await Question.find({
      category: "foundationalAssessment",
      isActive: true,
    });

    const answerKey = {};
    questions.forEach((question) => {
      // Assuming the LAST option in the array is the correct answer
      // OR add a "correctAnswer" field to your Question schema
      if (question.options && question.options.length > 0) {
        answerKey[question._id] = question.options[question.options.length - 1];
      }
    });

    return answerKey;
  } catch (error) {
    console.error("Error fetching answer key:", error);
    return {};
  }
}

// Helper function to normalize answers
function normalizeAnswer(answer) {
  if (answer === null || answer === undefined) return "";
  return String(answer).trim();
}

// ✅ CALCULATE FOUNDATIONAL SCORE FROM DATABASE
async function calculateFoundationalScore(studentAnswers) {
  const FOUNDATIONAL_ANSWER_KEY = await getFoundationalAnswerKey(); // ← FROM DATABASE

  let correctCount = 0;
  const results = [];
  const totalQuestions = Object.keys(FOUNDATIONAL_ANSWER_KEY).length;

  Object.entries(FOUNDATIONAL_ANSWER_KEY).forEach(([id, correctAnswer]) => {
    const studentAnswer = studentAnswers[id];
    const normalizedStudent = String(studentAnswer || "").trim();
    const normalizedCorrect = String(correctAnswer || "").trim();
    const isCorrect = normalizedStudent === normalizedCorrect;

    results.push({
      questionId: id,
      studentAnswer: normalizedStudent,
      correctAnswer: normalizedCorrect,
      isCorrect: isCorrect,
    });

    if (isCorrect) {
      correctCount++;
    }
  });

  const scorePercent = Math.round((correctCount / totalQuestions) * 100);

  console.log("\n📊 FOUNDATIONAL EXAM BREAKDOWN:");
  console.log(`Total Questions: ${totalQuestions}`);
  console.log(`Correct: ${correctCount}`);
  console.log(`Score: ${scorePercent}%\n`);

  return {
    score: scorePercent,
    correctCount: correctCount,
    totalQuestions: totalQuestions,
    wrongAnswers: results.filter((r) => !r.isCorrect).map((r) => r.questionId),
    detailedResults: results,
  };
}

// ✅ ANALYZE PREREQUISITES FROM DATABASE
async function analyzePrerequisites(foundational) {
  if (!foundational)
    return {
      summary: "No foundational data provided",
      mathScore: 0,
      technicalScore: 0,
      communicationScore: 0,
      timeScore: 0,
      overallScore: 0,
      warnings: [],
      recommendations: [],
    };

  const FOUNDATIONAL_ANSWER_KEY = await getFoundationalAnswerKey();

  // Calculate scores based on actual answers
  let mathScore = 0;
  let techScore = 0;
  let communicationScore = 0;
  let timeScore = 0;

  // Math questions (prereq_001-003)
  if (
    foundational["found_prereq_001"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_001"]
  )
    mathScore += 2;
  if (
    foundational["found_prereq_002"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_002"]
  )
    mathScore += 2;
  if (
    foundational["found_prereq_003"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_003"]
  )
    mathScore += 1;

  // Technical questions (prereq_006-012)
  if (
    foundational["found_prereq_006"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_006"]
  )
    techScore += 2;
  if (
    foundational["found_prereq_007"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_007"]
  )
    techScore += 1;
  if (
    foundational["found_prereq_008"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_008"]
  )
    techScore += 1;
  if (
    foundational["found_prereq_009"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_009"]
  )
    techScore += 1;

  // Communication (prereq_004-005, 013-015)
  if (
    foundational["found_prereq_004"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_004"]
  )
    communicationScore += 2;
  if (
    foundational["found_prereq_005"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_005"]
  )
    communicationScore += 1;
  if (
    foundational["found_prereq_013"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_013"]
  )
    communicationScore += 1;
  if (
    foundational["found_prereq_014"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_014"]
  )
    communicationScore += 1;
  if (
    foundational["found_prereq_015"] ===
    FOUNDATIONAL_ANSWER_KEY["found_prereq_015"]
  )
    communicationScore += 1;

  // Time/Study habits (study_001-005)
  if (
    foundational["found_study_001"] ===
    FOUNDATIONAL_ANSWER_KEY["found_study_001"]
  )
    timeScore += 2;
  if (
    foundational["found_study_002"] ===
    FOUNDATIONAL_ANSWER_KEY["found_study_002"]
  )
    timeScore += 1;
  if (
    foundational["found_study_003"] ===
    FOUNDATIONAL_ANSWER_KEY["found_study_003"]
  )
    timeScore += 1;
  if (
    foundational["found_study_004"] ===
    FOUNDATIONAL_ANSWER_KEY["found_study_004"]
  )
    timeScore += 1;
  if (
    foundational["found_study_005"] ===
    FOUNDATIONAL_ANSWER_KEY["found_study_005"]
  )
    timeScore += 1;

  // Convert to 0-5 scale
  mathScore = Math.min(5, Math.round(mathScore));
  techScore = Math.min(5, Math.round((techScore * 5) / 6));
  communicationScore = Math.min(5, Math.round((communicationScore * 5) / 6));
  timeScore = Math.min(5, Math.round((timeScore * 5) / 5));
  const overallScore = Math.round(
    (mathScore + techScore + communicationScore + timeScore) / 4,
  );

  // Generate warnings and recommendations
  const warnings = [];
  const recommendations = [];

  if (mathScore < 3) {
    warnings.push("Limited math background");
    recommendations.push("Review basic algebra and percentages");
  }

  if (techScore < 3) {
    warnings.push("Limited technical experience");
    recommendations.push("Practice basic computer skills before classes start");
  }

  if (timeScore < 3) {
    warnings.push("Limited study time available");
    recommendations.push(
      "Consider part-time enrollment or time management strategies",
    );
  }

  return {
    summary: `Student shows ${overallScore >= 4 ? "strong" : overallScore >= 3 ? "moderate" : "basic"} foundational readiness`,
    mathScore,
    technicalScore: techScore,
    communicationScore,
    timeScore,
    overallScore,
    warnings,
    recommendations,
  };
}

// Save evaluation results
router.post("/save-evaluation", async (req, res) => {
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
      programScores,
    } = req.body;

    if (!userId || !recommendedCourse || !percent) {
      return res.status(400).json({
        success: false,
        message:
          "Missing required fields: userId, recommendedCourse, or percent",
      });
    }

    const evaluationDoc = new Evaluation({
      userId,
      userName: userName || "Anonymous User",
      userEmail: userEmail || "",
      evaluation: evaluation || "No evaluation details provided",
      detailedEvaluation:
        detailedEvaluation || "No evaluation details provided",
      recommendations: recommendations || "No specific recommendations",
      recommendedCourse,
      percent,
      programScores: programScores || {},
      submissionDate: new Date(),
    });

    await evaluationDoc.save();

    console.log("✅ Evaluation saved for user:", userId);
    res.status(201).json({
      success: true,
      message: "Evaluation saved successfully",
      evaluationId: evaluationDoc._id,
      data: evaluationDoc,
    });
  } catch (error) {
    console.error("❌ Error saving evaluation:", error);
    res.status(500).json({
      success: false,
      message: "Failed to save evaluation",
      error: error.message,
    });
  }
});

router.get("/get-evaluations/:userId", async (req, res) => {
  try {
    const { userId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid ID format" });
    }

    const evaluations = await Evaluation.find({ userId: userId }).sort({
      submissionDate: -1,
    });

    return res.status(200).json({
      success: true,
      count: evaluations.length,
      data: evaluations,
    });
  } catch (error) {
    console.error("🔥 Backend Error:", error);
    return res.status(500).json({
      success: false,
      message: "Internal Server Error",
      error: error.message,
    });
  }
});

function flattenAnswers(nested) {
  const flat = {};
  if (nested.academicAptitude)
    Object.entries(nested.academicAptitude).forEach(([q, v]) => {
      flat[`academicAptitude.${q}`] = v;
    });
  if (nested.technicalSkills)
    Object.entries(nested.technicalSkills).forEach(([q, v]) => {
      flat[`technicalSkills.${q}`] = v;
    });
  if (nested.careerInterest)
    Object.entries(nested.careerInterest).forEach(([q, v]) => {
      flat[`careerInterest.${q}`] = v;
    });
  if (nested.learningWorkStyle)
    Object.entries(nested.learningWorkStyle).forEach(([q, v]) => {
      flat[`learningStyle.${q}`] = v;
    });
  return flat;
}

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

// ✅ MAIN EVALUATION ROUTE - WITH DATABASE INTEGRATION
router.post("/evaluate-assessment", async (req, res) => {
  console.log("🎯 /api/evaluate-assessment endpoint hit!");
  console.log("📦 Request body:", JSON.stringify(req.body, null, 2));

  try {
    const { userId, fullName, email, preferredCourse, answers, programScores } =
      req.body;

    if (!userId || !answers) {
      console.error("❌ Validation failed: Missing userId or answers");
      return res.status(400).json({ error: "Missing required fields" });
    }

    const flatAnswers = flattenAnswers(answers);
    const formatted = formatAnswers(flatAnswers);

    if (!formatted.trim()) {
      console.error("❌ No valid answers after formatting");
      return res.status(400).json({ error: "No valid answers provided" });
    }

    console.log("📝 Formatted answers length:", formatted.length);

    // Calculate foundational assessment scores if available
    let foundationalSection = "";
    let prereqAnalysis = null;
    let foundationalScore = 0;
    let weaknesses = [];
    let foundationalDetails = null;

    if (
      answers.foundationalAssessment &&
      Object.keys(answers.foundationalAssessment).length > 0
    ) {
      console.log("🔍 Analyzing Foundational Assessment...");

      // ✅ AWAIT async functions
      prereqAnalysis = await analyzePrerequisites(
        answers.foundationalAssessment,
      );
      foundationalDetails = await calculateFoundationalScore(
        answers.foundationalAssessment,
      );

      foundationalScore = foundationalDetails.score;
      weaknesses = foundationalDetails.wrongAnswers;

      console.log(`\n🎯 FINAL FOUNDATIONAL SCORE: ${foundationalScore}%`);
      console.log(`📉 Weaknesses: ${weaknesses.length} questions incorrect`);
      console.log(
        `📈 Strengths: ${foundationalDetails.correctCount} questions correct`,
      );

      foundationalSection = `
FOUNDATIONAL ASSESSMENT:
- Score: ${foundationalScore}% (${foundationalDetails.correctCount}/${foundationalDetails.totalQuestions} correct)
- Math Foundation: ${prereqAnalysis.mathScore}/5
- Technical Aptitude: ${prereqAnalysis.technicalScore}/5  
- Communication Skills: ${prereqAnalysis.communicationScore}/5
- Time Commitment: ${prereqAnalysis.timeScore}/5
- Overall Readiness: ${prereqAnalysis.overallScore}/5

${prereqAnalysis.warnings.length > 0 ? "AREAS NEEDING ATTENTION:\n" + prereqAnalysis.warnings.map((w) => `  - ${w}`).join("\n") + "\n" : ""}
${prereqAnalysis.recommendations.length > 0 ? "PREPARATION RECOMMENDATIONS:\n" + prereqAnalysis.recommendations.map((r) => `  - ${r}`).join("\n") + "\n" : ""}

Note: Student answered ${foundationalDetails.correctCount} out of ${foundationalDetails.totalQuestions} prerequisite questions correctly, indicating ${foundationalScore >= 70 ? "strong" : foundationalScore >= 50 ? "moderate" : "basic"} foundational readiness.
`;
    }

    const prompt = `
You are a career guidance assistant for CCDI Sorsogon, helping students identify the most suitable technology program based on their aptitudes, interests, and circumstances.

AVAILABLE PROGRAMS:
1. BSCS (Computer Science) — Focuses on software development, algorithms, theoretical computing, and mathematics. Prepares students for software engineering, AI/ML, and research roles.
2. BSIT (Information Technology) — Focuses on IT infrastructure, networking, system administration, and cybersecurity. Prepares students for network admin, IT support, and security roles.
3. BSIS (Information Systems) — Bridges business and technology through data analysis, systems analysis, and IT project management. Prepares students for business analyst and IT consulting roles.
4. BSET Electronics Technology — Focuses on electronic systems, circuits, microcontrollers, robotics, automation, and embedded systems. Prepares students for electronics technician and design roles.
5. BSET Electrical Technology — Focuses on electrical power systems, motors, transformers, industrial control, PLC programming, and electrical installation. Prepares students for electrical technician and industrial roles.

STUDENT PROFILE:
- Name: ${fullName || "Student"}
- Initially Interested In: ${preferredCourse || "Not specified"}
${foundationalSection}

STUDENT ASSESSMENT RESPONSES:
${formatted}

EVALUATION CRITERIA:
Analyze the student's responses across these dimensions:
- Academic Aptitude: Math skills, theoretical vs. practical preference, learning style
- Technical Interests: Software vs. hardware, systems vs. applications, business vs. pure tech
- Career Goals: Desired work environment, job type, industry preferences
- Logistics & Resources: Financial capacity, time availability, equipment access, physical requirements

RESPONSE REQUIREMENTS:
1. **recommendedCourse**: Must be EXACTLY one of: "BSCS", "BSIT", "BSIS", "BSET Electronics Technology", "BSET Electrical Technology"
2. **summary**: 2-3 sentences highlighting the student's strongest aptitudes and interests
3. **result**: A clear statement of your primary recommendation and why it's the best fit (3-4 sentences)
4. **detailedEvaluation**: A comprehensive analysis (4-6 sentences) covering all aspects
5. **percent**: Assign an ABSOLUTE confidence score (0-100) for EACH program independently based on assessment fit:
   - Top program: 70-95 for strong matches
   - Secondary programs: 30-60 for moderate fits
   - Weak matches: 0-25
   - Scores DO NOT need to sum to 100
6. **categoryScores**: Assign a score from 0 to 100 for EACH of the following categories, based on how well the student aligns with the **recommended program**:
   - academic: How well their academic aptitude (math, logic, learning style) matches the program's demands
   - technical: How well their technical interests and hands-on skills fit the program's focus
   - career: How aligned their career goals and job preferences are with typical outcomes of this program
   - logistics: How feasible the program is given their resources, time, equipment, and personal situation
7. **categoryExplanations**: Specific reasons for each category score (1-2 sentences each):
   - academicReason: Why their academic aptitude fits this program
   - technicalReason: Why their technical skills match this program
   - careerReason: Why their career goals align with this program
   - logisticsReason: Why this program is logistically feasible for them
8. **successRoadmap**: A list of 3-5 specific topics or skills the student should study BEFORE starting the recommended program to ensure success.
9. **examAnalysis**: ${
      foundationalScore > 0
        ? `The student scored ${foundationalScore}% on the foundational exam. Provide a balanced, encouraging analysis that:
   - If score is 70%+: Acknowledge strong performance and mention 1-2 areas for minor improvement
   - If score is 50-69%: Note moderate performance, highlight strengths, and suggest 2-3 specific areas to review
   - If score is 30-49%: Recognize effort, identify 3-4 key areas needing focused study, provide encouragement
   - If score is below 30%: Be supportive and constructive, identify foundational gaps, recommend structured review plan
   Keep the tone positive and actionable in 2-3 sentences.`
        : "No foundational exam data available."
    }
10. **preparationNeeded**: An array of 3 specific study topics based on their assessment responses and exam performance.

IMPORTANT GUIDELINES:
- Base your recommendation on the ASSESSMENT DATA, not just their initial preference
- Be specific and personalized in category explanations
- Use the student's actual answers to justify each category
- Make explanations actionable and encouraging
- For examAnalysis, be honest but constructive - low scores should prompt supportive guidance, not harsh criticism

CRITICAL RULES FOR PERCENTAGES:
- If student shows EXTREME alignment with one program, top score MUST be 85-95
- Never give >60% to more than two programs
- Programs with no relevant skills/interests should score ≤15

Respond ONLY with valid JSON (no markdown, no explanation):
{
  "summary": "string",
  "result": "string",
  "detailedEvaluation": "string",
  "recommendations": "A personalized advice based on the answers of the student. Make it simple and beginner friendly.",
  "recommendedCourse": "BSCS|BSIT|BSIS|BSET Electronics Technology|BSET Electrical Technology",
  "percent": {
    "BSCS": number,
    "BSIT": number,
    "BSIS": number,
    "BSET Electronics Technology": number,
    "BSET Electrical Technology": number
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

    console.log("🤖 Calling Gemini API...");

    const model = genAI.getGenerativeModel({
      model: "gemini-3-flash-preview",
      generationConfig: {
        responseMimeType: "application/json",
      },
    });

    const aiResponse = await model.generateContent(prompt);
    const raw = aiResponse.response.text();
    console.log("📥 Raw AI response:", raw.substring(0, 200) + "...");

    const parsed = JSON.parse(raw);

    if (!parsed.recommendedCourse || !parsed.percent) {
      throw new Error(
        "Invalid AI response: missing recommendedCourse or percent",
      );
    }

    console.log("✅ AI response parsed successfully");
    console.log("📊 Recommended course:", parsed.recommendedCourse);

    const evaluationDoc = new Evaluation({
      userId,
      userName: fullName || "Anonymous User",
      userEmail: email || "",
      evaluation: parsed.result || "No evaluation details provided",
      detailedEvaluation:
        parsed.detailedEvaluation || "No evaluation details provided",
      recommendations: parsed.recommendations || "No specific recommendations",
      percent: parsed.percent,
      recommendedCourse: parsed.recommendedCourse,
      categoryScores: parsed.categoryScores || {
        academic: 0,
        technical: 0,
        career: 0,
        logistics: 0,
      },
      categoryExplanations: parsed.categoryExplanations || {
        academicReason: "No explanation provided",
        technicalReason: "No explanation provided",
        careerReason: "No explanation provided",
        logisticsReason: "No explanation provided",
      },
      submissionDate: new Date(),
      examAnalysis: parsed.examAnalysis || "",
      successRoadmap: parsed.successRoadmap || "",
      preparationNeeded: parsed.preparationNeeded || [],
      foundationalScore: foundationalScore,
      weaknesses: weaknesses,
      prereqAnalysis: prereqAnalysis,
    });

    await evaluationDoc.save();

    const result = {
      success: true,
      summary: parsed.summary,
      evaluation: parsed.result,
      detailedEvaluation: parsed.detailedEvaluation,
      recommendations: parsed.recommendations,
      recommendedProgram: parsed.recommendedCourse,
      user: {
        _id: userId,
        name: fullName || "Student",
        email: email || "",
        preferredCourse: preferredCourse || "Undecided",
      },
      percent: parsed.percent,
      programScores: programScores || {},
      submissionDate: new Date().toISOString(),
      answers,
      categoryExplanations: parsed.categoryExplanations,
      categoryScores: parsed.categoryScores,
      preparationNeeded: parsed.preparationNeeded || null,
      evaluationId: evaluationDoc._id,
      successRoadmap: parsed.successRoadmap,
      foundationalScore: foundationalScore,
      weaknesses: weaknesses,
      prereqAnalysis: prereqAnalysis,
      examAnalysis: parsed.examAnalysis,
    };

    console.log("✅ Sending response to client");
    res.json(result);
  } catch (error) {
    console.error("❌ Evaluation error:", error);
    res.status(500).json({
      error: "Failed to generate evaluation",
      message: error.message || "Unknown error",
    });
  }
});

module.exports = router;
