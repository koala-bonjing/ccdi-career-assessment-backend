const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
require("dotenv").config();
const { GoogleGenerativeAI } = require("@google/generative-ai");
const Evaluation = require("../models/Evaluation");
const Question = require("../models/Question");

const genAI = new GoogleGenerativeAI(process.env.VITE_GEMINI_API_KEY);

// ✅ UPDATED: Fetch answer key with new fields
async function getFoundationalAnswerKey() {
  try {
    const questions = await Question.find({
      category: "foundationalAssessment",
      isActive: true,
    }).sort({ order: 1 });

    return questions.map((q) => ({
      id: q._id.toString(),
      text: q.questionText,
      questionType: q.questionType, // ✅ NEW
      correctAnswer: q.correctAnswer || "",
      scoringRubric: q.scoringRubric
        ? Object.fromEntries(q.scoringRubric)
        : null, // ✅ NEW
      subCategory: q.subCategory || "general",
      weight: q.weight || 1,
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
      model: "gemini-3-flash-preview",
      generationConfig: { responseMimeType: "application/json" },
    });

    const aiResponse = await model.generateContent(prompt);
    const parsed = JSON.parse(aiResponse.response.text());

    return parsed;
  } catch (error) {
    console.error("❌ Batched AI grading error:", error);
    return subjectiveQuestions.map((_, idx) => ({
      questionIndex: idx,
      pointsAwarded: subjectiveQuestions[idx].weight * 0.5,
      percentageAwarded: 50,
      reasoning: "AI grading unavailable - partial credit given",
    }));
  }
}

// ✅ COMPLETELY REWRITTEN: Calculate foundational score with new question types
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

  console.log("\n🔍 Starting Foundational Assessment Grading...");
  console.log(`📊 Total questions: ${answerKey.length}`);

  // ✅ GRADE EACH QUESTION BASED ON TYPE
  answerKey.forEach((q) => {
    const studentAnswer = studentAnswers[q.id];
    totalPossiblePoints += q.weight;

    let earnedPoints = 0;
    let isCorrect = false;
    let gradingReasoning = "";

    console.log(`\n📝 Grading: ${q.text.substring(0, 60)}...`);
    console.log(`   Type: ${q.questionType}`);
    console.log(`   Student answered: "${studentAnswer}"`);

    // ============ MULTIPLE CHOICE ============
    if (q.questionType === "multiple_choice") {
      if (!studentAnswer) {
        gradingReasoning = "Not answered";
      } else {
        const normalizedStudent = String(studentAnswer).trim().toLowerCase();
        const normalizedCorrect = String(q.correctAnswer).trim().toLowerCase();

        if (normalizedStudent === normalizedCorrect) {
          earnedPoints = q.weight;
          isCorrect = true;
          correctCount++;
          gradingReasoning = "Correct";
        } else {
          gradingReasoning = `Incorrect. Expected: "${q.correctAnswer}"`;
          wrongAnswers.push({
            question: q.text,
            studentAnswer: studentAnswer,
            correctAnswer: q.correctAnswer,
            subCategory: q.subCategory,
          });
        }
      }
      console.log(
        `   ✅ Multiple choice: ${isCorrect ? "CORRECT" : "WRONG"} (${earnedPoints}/${q.weight} pts)`,
      );
    }

    // ============ SELF ASSESSMENT ============
    else if (q.questionType === "self_assessment") {
      if (!studentAnswer || !studentAnswer.trim()) {
        gradingReasoning = "Not answered";
      } else if (q.scoringRubric) {
        // Use exact rubric mapping
        const multiplier = q.scoringRubric[studentAnswer];

        if (multiplier !== undefined) {
          earnedPoints = q.weight * multiplier;
          isCorrect = multiplier >= 0.75;
          gradingReasoning = `Self-assessment: ${Math.round(multiplier * 100)}% proficiency`;

          if (multiplier < 0.5) {
            wrongAnswers.push({
              question: q.text,
              studentAnswer: studentAnswer,
              correctAnswer: "[Self-assessment: Needs improvement]",
              subCategory: q.subCategory,
            });
          }
        } else {
          // Answer not found in rubric - give minimal credit
          earnedPoints = q.weight * 0.25;
          gradingReasoning = "Self-assessment: Answer not in scoring rubric";
          console.warn(
            `⚠️  Answer "${studentAnswer}" not found in rubric for question "${q.text}"`,
          );
        }
      } else {
        // No rubric exists - give partial credit
        earnedPoints = q.weight * 0.5;
        gradingReasoning =
          "Self-assessment: Partial credit (no rubric defined)";
      }

      if (isCorrect) correctCount++;
      console.log(
        `   ✅ Self-assessment: ${Math.round((earnedPoints / q.weight) * 100)}% (${earnedPoints}/${q.weight} pts)`,
      );
    }

    // ============ OPEN-ENDED (AI GRADING) ============
    else if (q.questionType === "open_ended") {
      if (!studentAnswer || String(studentAnswer).trim().length < 5) {
        gradingReasoning = "No substantial answer provided";
        console.log(`   ⏭️  Open-ended: Skipped - no answer`);
      } else {
        // Collect for batch AI grading
        subjectiveQuestionsToGrade.push({
          questionId: q.id,
          questionText: q.text,
          correctAnswer: q.correctAnswer,
          studentAnswer: studentAnswer,
          weight: q.weight,
          subCategory: q.subCategory,
        });
        console.log(`   🤖 Open-ended: Queued for AI grading`);
        return; // Skip adding to results now - will add after AI grading
      }
    }

    // ============ UNKNOWN TYPE (FALLBACK) ============
    else {
      console.warn(`⚠️  Unknown question type: ${q.questionType}`);
      gradingReasoning = "Unknown question type - no credit given";
    }

    // Add to total
    totalEarnedPoints += earnedPoints;

    // Add result
    results.push({
      questionId: q.id,
      questionText: q.text,
      studentAnswer: studentAnswer || "Not Answered",
      correctAnswer:
        q.questionType === "self_assessment"
          ? "[Self-Assessment]"
          : q.correctAnswer,
      isCorrect: isCorrect,
      weight: q.weight,
      earnedPoints: earnedPoints,
      maxPoints: q.weight,
      gradingReasoning: gradingReasoning,
      isSubjective: q.questionType !== "multiple_choice",
      subCategory: q.subCategory,
    });
  });

  // ✅ BATCH GRADE OPEN-ENDED QUESTIONS (if any)
  let subjectiveGradingDetails = [];

  if (subjectiveQuestionsToGrade.length > 0) {
    console.log(
      `\n🤖 Batch grading ${subjectiveQuestionsToGrade.length} open-ended questions...`,
    );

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

  // ✅ CALCULATE FINAL SCORE
  const scorePercent =
    totalPossiblePoints > 0
      ? Math.round((totalEarnedPoints / totalPossiblePoints) * 100)
      : 0;

  console.log(`\n📊 ========== FINAL FOUNDATIONAL SCORE ==========`);
  console.log(
    `   Score: ${scorePercent}% (${totalEarnedPoints}/${totalPossiblePoints} points)`,
  );
  console.log(`   Correct: ${correctCount}/${answerKey.length} questions`);
  console.log(`================================================\n`);

  return {
    score: scorePercent,
    earnedPoints: totalEarnedPoints,
    totalPossible: totalPossiblePoints,
    correctCount: correctCount,
    totalQuestions: answerKey.length,
    results: results,
    wrongAnswers: wrongAnswers,
    subjectiveGradingDetails: subjectiveGradingDetails,
  };
}

// ✅ UPDATED: Analyze prerequisites with new subcategories
async function analyzePrerequisites(foundationalDetails) {
  if (!foundationalDetails) return null;

  const results = foundationalDetails.results || [];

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

  // ✅ UPDATED: Use new subcategories (prerequisites, studyHabits, problemSolving)
  const prereqScore = getCatScore("prerequisites");
  const studyScore = getCatScore("studyHabits");
  const logicScore = getCatScore("problemSolving");

  const overallScore = Math.round((prereqScore + studyScore + logicScore) / 3);

  const warnings = [];
  if (prereqScore < 3)
    warnings.push(
      "Basic skills (math, English, computer literacy) need reinforcement",
    );
  if (studyScore < 3)
    warnings.push("Study habits and time management need improvement");
  if (logicScore < 3)
    warnings.push("Problem-solving and logical thinking need practice");
  if (foundationalDetails.score < 50)
    warnings.push("Overall foundational readiness is low");

  const recommendations = [];
  if (prereqScore < 3)
    recommendations.push("Practice basic math, English, and computer skills");
  if (studyScore < 3)
    recommendations.push("Develop better study habits and time management");
  if (logicScore < 3)
    recommendations.push("Work on logic puzzles and problem-solving exercises");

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
      console.log("🔍 Analyzing Foundational Assessment...");

      foundationalDetails = await calculateFoundationalScore(
        answers.foundationalAssessment,
      );

      prereqAnalysis = await analyzePrerequisites(foundationalDetails);

      foundationalScore = foundationalDetails.score;
      weaknesses = foundationalDetails.wrongAnswers;

      // ✅ Updated section text with new categories
      foundationalSection = `
  FOUNDATIONAL ASSESSMENT:
  - Score: ${foundationalScore}% (${foundationalDetails.correctCount}/${foundationalDetails.totalQuestions} correct)
  - Points Earned: ${foundationalDetails.earnedPoints}/${foundationalDetails.totalPossible}
  - Prerequisites (Math, English, Computer): ${prereqAnalysis.prerequisites}/5
  - Study Habits & Time Management: ${prereqAnalysis.studyHabits}/5  
  - Problem Solving & Logic: ${prereqAnalysis.problemSolving}/5
  - Overall Readiness: ${prereqAnalysis.overallScore}/5
  `;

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
  8. **successRoadmap**: A list of 3-5 specific topics or skills the student should study BEFORE starting the recommended program to ensure success. Make it beginner friendly.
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

    // ✅ SAVE TO DATABASE Yess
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
      weaknesses: weaknesses,
      prereqAnalysis: prereqAnalysis,
      examAnalysis: parsed.examAnalysis,
      foundationalDetails: foundationalDetails,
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
