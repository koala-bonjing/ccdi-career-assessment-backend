const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
require("dotenv").config();

const evalRoutes = require("./routes/evaluationRoutes");
const questionRoutes = require("./routes/questionRoutes");
const authRoutes = require("./routes/authRoutes");
const assessmentRoutes = require("./routes/assessmentRoutes");
const questionRoute = require("./routes/questionRoutes");
const evaluationRoute = require("./routes/evaluationRoutes");
const userRoutes = require("./routes/userRoutes");

const app = express();
const PORT = process.env.PORT || 4000;
const HOST = process.env.HOST || "0.0.0.0";

// CORS Configuration
const corsOptions = {
  origin: [
    "http://localhost:5173",
    "http://localhost:3000",
    "https://ccdi-career-assestment.vercel.app",
  ],
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true,
  optionsSuccessStatus: 200,
};

// Apply CORS middleware ONCE
app.use(cors(corsOptions));

// Body parser middleware
app.use(express.json());

// Root route
app.get("/", (req, res) => {
  res.status(200).json({
    status: "success",
    message: "Welcome to the CCDI Evaluation API",
    endpoints: {
      evaluations: "/api/evaluations",
      saveEvaluation: "/api/save-evaluation",
      getEvaluations: "/api/get-evaluation",
      evaluateAssessment: "/api/evaluate-assessment",
    },
    timestamp: new Date().toISOString(),
  });
});

// ✅ API Routes - MUST COME BEFORE 404 HANDLER
app.use("/api", evalRoutes);
app.use("/api", questionRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/evaluations", assessmentRoutes);
app.use("/api/questions", questionRoute);
app.use("/api/evaluations", evaluationRoute);
app.use("/api/users", userRoutes);

// ✅ 404 Handler - MUST BE LAST (after all other routes)
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.method} ${req.path} not found`,
    availableRoutes: [
      "GET /",
      "POST /api/evaluate-assessment",
      "POST /api/save-evaluation",
      "GET /api/get-evaluations/:userId",
    ],
  });
});

// Connect to MongoDB and start server
mongoose
  .connect(process.env.MONGO_DB_URI)
  .then(() => {
    app.listen(PORT, HOST, () =>
      console.log(`✅ Server running on http://${HOST}:${PORT}`),
    );
  })
  .catch((err) => console.error("MongoDB connection error:", err));
