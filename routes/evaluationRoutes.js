const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
require("dotenv").config();
const { GoogleGenerativeAI } = require("@google/generative-ai");
const Evaluation = require("../models/Evaluation");
const Question = require("../models/Question");

const genAI = new GoogleGenerativeAI(process.env.VITE_GEMINI_API_KEY);

async function getFoundationalAnswerKey() {
  try {
    const questions = await Question.find({
      category: "foundationalAssessment",
      isActive: true,
    }).sort({ order: 1 });

    return questions.map((q) => ({
      id: q._id.toString(),
      text: (q.questionText || "").trim(),
      correct: (q.correctAnswer || "").trim(),
      subCategory: q.subCategory || "general",
      weight: q.weight || 1,
      isSubjective: !q.options || q.options.length === 0,
      options: q.options || [],
    }));
  } catch (error) {
    console.error("❌ Error fetching answer key:", error);
    return [];
  }
}

// ✅ BATCHED AI GRADING - All subjective questions in ONE API call
async function gradeAllSubjectiveAnswers(subjectiveQuestions) {
  if (subjectiveQuestions.length === 0) {
    return [];
  }

  const questionsFormatted = subjectiveQuestions
    .map(
      (q, idx) => `
  QUESTION ${idx + 1}:
  Question Text: ${q.questionText}
  Expected Answer: ${q.correctAnswer}
  Student's Answer: ${q.studentAnswer}
  Max Points: ${q.weight}
  `,
    )
    .join("\n---\n");

  const prompt = `You are grading ${subjectiveQuestions.length} open-ended assessment questions. 

  For each question, evaluate the student's answer and award points based on understanding:
  - Full points if answer demonstrates clear understanding of the concept
  - 75% if answer is mostly correct with minor gaps
  - 50% if answer shows partial understanding
  - 25% if answer shows minimal understanding or effort
  - 0% if answer is wrong, nonsensical, or shows no understanding

  ${questionsFormatted}

  Respond ONLY with valid JSON array (one object per question, in order):
  [
    {
      "questionIndex": 0,
      "pointsAwarded": number (0 to max points),
      "percentageAwarded": number (0 to 100),
      "reasoning": "Brief explanation (1-2 sentences)"
    },
    ...
  ]`;

  try {
    const model = genAI.getGenerativeModel({
      model: "gemini-1.5-flash",
      generationConfig: { responseMimeType: "application/json" },
    });

    const aiResponse = await model.generateContent(prompt);
    const parsed = JSON.parse(aiResponse.response.text());

    return parsed;
  } catch (error) {
    console.error("❌ Batched AI grading error:", error);
    // Fallback: Give 50% credit to all if AI fails
    return subjectiveQuestions.map((_, idx) => ({
      questionIndex: idx,
      pointsAwarded: subjectiveQuestions[idx].weight * 0.5,
      percentageAwarded: 50,
      reasoning: "AI grading unavailable - partial credit given",
    }));
  }
}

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
  let correctCount = 0; // ✅ Actual count of correct answers
  const totalQuestions = answerKey.length; // ✅ Actual count of questions
  const results = [];
  const wrongAnswers = []; // ✅ Track wrong answers
  const subjectiveQuestionsToGrade = [];

  // ✅ STEP 1: Grade objective questions & collect subjective ones
  answerKey.forEach((q, index) => {
    const studentAnswer = studentAnswers[q.id] || studentAnswers[q.text];
    totalPossiblePoints += q.weight;

    if (q.isSubjective) {
      // Collect for batch grading
      if (!studentAnswer || String(studentAnswer).trim().length < 5) {
        // Too short = 0 points immediately
        results.push({
          questionId: q.id,
          questionText: q.text,
          studentAnswer: studentAnswer || "Not Answered",
          correctAnswer: "[Open-ended - AI Graded]",
          isCorrect: false,
          weight: q.weight,
          earnedPoints: 0,
          maxPoints: q.weight,
          gradingReasoning: "No substantial answer provided",
          isSubjective: true,
          subCategory: q.subCategory,
        });
      } else {
        // Queue for AI grading
        subjectiveQuestionsToGrade.push({
          index: index,
          questionId: q.id,
          questionText: q.text,
          correctAnswer: q.correct,
          studentAnswer: studentAnswer,
          weight: q.weight,
          subCategory: q.subCategory,
        });
      }
    } else {
      // ✅ OBJECTIVE GRADING (Multiple Choice)
      const normalizedStudent = String(studentAnswer || "")
        .trim()
        .toLowerCase();
      const normalizedCorrect = String(q.correct).trim().toLowerCase();

      // ✅ Now safe to log here — variables are in scope
      console.log(
        `Comparing ID: ${q.id} | User: "${normalizedStudent}" | Correct: "${normalizedCorrect}"`,
      );

      let isCorrect = false;
      let earnedPoints = 0;

      if (normalizedStudent === normalizedCorrect && studentAnswer) {
        isCorrect = true;
        earnedPoints = q.weight;
        correctCount++; // ✅ Increment correct count
      } else {
        // ✅ Track wrong answers
        wrongAnswers.push({
          question: q.text,
          studentAnswer: studentAnswer || "Not Answered",
          correctAnswer: q.correct,
          subCategory: q.subCategory,
        });
      }

      totalEarnedPoints += earnedPoints;

      results.push({
        questionId: q.id,
        questionText: q.text,
        studentAnswer: studentAnswer || "Not Answered",
        correctAnswer: q.correct,
        isCorrect: isCorrect,
        weight: q.weight,
        earnedPoints: earnedPoints,
        maxPoints: q.weight,
        gradingReasoning: isCorrect
          ? "Correct"
          : `Incorrect. Expected: "${q.correct}"`,
        isSubjective: false,
        subCategory: q.subCategory,
      });
    }
  });

  // ✅ STEP 2: Batch grade all subjective questions at once
  let subjectiveGradingDetails = [];

  if (subjectiveQuestionsToGrade.length > 0) {
    console.log(
      `🤖 Batch grading ${subjectiveQuestionsToGrade.length} subjective questions...`,
    );

    const gradingResults = await gradeAllSubjectiveAnswers(
      subjectiveQuestionsToGrade,
    );

    gradingResults.forEach((grading) => {
      const q = subjectiveQuestionsToGrade[grading.questionIndex];
      const earnedPoints = Math.min(grading.pointsAwarded, q.weight);
      const isCorrect = grading.percentageAwarded >= 75; // 75%+ = "correct"

      if (isCorrect) {
        correctCount++; // ✅ Count as correct if 75%+
      } else {
        wrongAnswers.push({
          question: q.questionText,
          studentAnswer: q.studentAnswer,
          correctAnswer: `[Expected concept: ${q.correctAnswer}]`,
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
        isCorrect: isCorrect,
        weight: q.weight,
        earnedPoints: earnedPoints,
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

  // ✅ STEP 3: Calculate final score
  const scorePercent = Math.round(
    (totalEarnedPoints / totalPossiblePoints) * 100,
  );

  return {
    score: scorePercent,
    earnedPoints: totalEarnedPoints,
    totalPossible: totalPossiblePoints,
    correctCount: correctCount, // ✅ Now this is an actual count
    totalQuestions: totalQuestions, // ✅ Now this is an actual count
    results: results,
    wrongAnswers: wrongAnswers, // ✅ Now this exists
    subjectiveGradingDetails: subjectiveGradingDetails,
  };
}

// ✅ ANALYZE CATEGORIES (Updated to use correct field names)
async function analyzePrerequisites(foundationalDetails) {
  if (!foundationalDetails) return null;

  const results = foundationalDetails.results || []; // ✅ Changed from detailedResults

  const getCatScore = (targetSubCategories) => {
    const targets = Array.isArray(targetSubCategories)
      ? targetSubCategories
      : [targetSubCategories];

    const catQuestions = results.filter((r) => targets.includes(r.subCategory));

    if (catQuestions.length === 0) {
      return Math.round(foundationalDetails.score / 20);
    }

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

  const mathScore = getCatScore(["math", "logic"]);
  const techScore = getCatScore(["technical", "problemSolving", "programming"]);
  const commsScore = getCatScore(["communication", "english", "literacy"]);
  const timeScore = getCatScore(["studyHabits", "logistics"]) || 3;

  const overallScore = Math.round(
    (mathScore + techScore + commsScore + timeScore) / 4,
  );

  const warnings = [];
  if (mathScore < 3) warnings.push("Mathematical logic needs reinforcement");
  if (techScore < 3) warnings.push("Technical problem-solving gaps detected");
  if (foundationalDetails.score < 50)
    warnings.push("Overall foundational readiness is low");

  const recommendations = [];
  if (mathScore < 3)
    recommendations.push("Practice basic algebra and logic puzzles");
  if (techScore < 3)
    recommendations.push(
      "Explore introductory coding or electronics tutorials",
    );
  if (commsScore < 3)
    recommendations.push(
      "Focus on technical documentation and reading comprehension",
    );

  return {
    summary:
      foundationalDetails.score > 70
        ? "Student shows strong foundational readiness for technical programs."
        : "Student shows potential but may require additional foundational support.",
    mathScore,
    technicalScore: techScore,
    communicationScore: commsScore,
    timeScore,
    overallScore,
    warnings,
    recommendations:
      recommendations.length > 0
        ? recommendations
        : ["Maintain current study habits and progress"],
  };
}

// ✅ AI FORMATTING HELPERS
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

// ✅ MAIN EVALUATION ROUTE
router.post("/evaluate-assessment", async (req, res) => {
  console.log("🎯 /api/evaluate-assessment endpoint hit!");

  try {
    const { userId, fullName, email, preferredCourse, answers, programScores } =
      req.body;

    if (!userId || !answers) {
      return res.status(400).json({ error: "Missing required fields" });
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
      console.log("🔍 Analyzing Foundational Assessment with AI grading...");

      foundationalDetails = await calculateFoundationalScore(
        answers.foundationalAssessment,
      );

      prereqAnalysis = await analyzePrerequisites(foundationalDetails);

      foundationalScore = foundationalDetails.score;
      weaknesses = foundationalDetails.wrongAnswers; // ✅ Now this exists

      // ✅ Now the text is accurate
      foundationalSection = `
  FOUNDATIONAL ASSESSMENT:
  - Score: ${foundationalScore}% (${foundationalDetails.correctCount}/${foundationalDetails.totalQuestions} correct)
  - Points Earned: ${foundationalDetails.earnedPoints}/${foundationalDetails.totalPossible}
  - Math Foundation: ${prereqAnalysis.mathScore}/5
  - Technical Aptitude: ${prereqAnalysis.technicalScore}/5  
  - Communication Skills: ${prereqAnalysis.communicationScore}/5
  - Time Commitment: ${prereqAnalysis.timeScore}/5
  - Overall Readiness: ${prereqAnalysis.overallScore}/5
  `;

      // ✅ Optional: Include subjective grading summary
      if (foundationalDetails.subjectiveGradingDetails.length > 0) {
        foundationalSection += `\nSUBJECTIVE QUESTIONS GRADED: ${foundationalDetails.subjectiveGradingDetails.length}\n`;
        foundationalDetails.subjectiveGradingDetails.forEach((detail, idx) => {
          foundationalSection += `  ${idx + 1}. ${detail.question.substring(0, 50)}... - ${detail.percentage}% (${detail.reasoning})\n`;
        });
      }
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
  8. **successRoadmap**: A list of 3-5 specific topics or skills the student should study BEFORE starting the recommended program to ensure success make it beginner friendly topic.
  9. **examAnalysis**: ${
    foundationalScore > 0
      ? `The student scored ${foundationalScore}% on the foundational exam (${foundationalDetails?.correctCount}/${foundationalDetails?.totalQuestions} questions correct). Provide a balanced, encouraging analysis that:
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

    console.log("🤖 Calling Gemini API for final evaluation...");
    const model = genAI.getGenerativeModel({
      model: "gemini-3-flash-preview",
      generationConfig: { responseMimeType: "application/json" },
    });

    const aiResponse = await model.generateContent(prompt);
    const parsed = JSON.parse(aiResponse.response.text());

    // ✅ SAVE TO DATABASE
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
      foundationalScore: foundationalScore,
    });

    await evaluationDoc.save();

    // ✅ SEND COMPLETE RESPONSE
    res.json({
      success: true,
      summary: parsed.summary,
      evaluation: parsed.result,
      detailedEvaluation: parsed.detailedEvaluation,
      recommendations: parsed.recommendations,
      recommendedProgram: parsed.recommendedCourse,
      user: { _id: userId, name: fullName, email: email },
      percent: parsed.percent,
      programScores: programScores || {},
      submissionDate: new Date().toISOString(),
      answers,
      categoryExplanations: parsed.categoryExplanations,
      categoryScores: parsed.categoryScores,
      preparationNeeded: parsed.preparationNeeded,
      evaluationId: evaluationDoc._id,
      successRoadmap: parsed.successRoadmap,
      foundationalScore: foundationalScore,
      weaknesses: weaknesses, // ✅ Now populated
      prereqAnalysis: prereqAnalysis,
      examAnalysis: parsed.examAnalysis,
      foundationalDetails: foundationalDetails, // ✅ Complete grading breakdown
    });
  } catch (error) {
    console.error("❌ Evaluation error:", error);
    res.status(500).json({ error: "Failed", message: error.message });
  }
});

// ✅ UTILITY ROUTES (unchanged)
router.post("/save-evaluation", async (req, res) => {
  try {
    const { userId, recommendedCourse, percent } = req.body;
    if (!userId || !recommendedCourse)
      return res.status(400).json({ success: false });
    const evaluationDoc = new Evaluation(req.body);
    await evaluationDoc.save();
    res.status(201).json({ success: true, evaluationId: evaluationDoc._id });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get("/get-evaluations/:userId", async (req, res) => {
  try {
    const { userId } = req.params;
    const evaluations = await Evaluation.find({ userId }).sort({
      submissionDate: -1,
    });
    res
      .status(200)
      .json({ success: true, count: evaluations.length, data: evaluations });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
