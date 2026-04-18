const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
require("dotenv").config();

// Import routes - clear names
const assessmentRoutes = require("./routes/evaluationRoutes"); // For taking assessments (contains /evaluate-assessment, /get-evaluations/:userId)
const adminEvaluationRoutes = require("./routes/userEvaluationRoutes"); // For admin CRUD operations
const questionRoutes = require("./routes/questionRoutes");
const authRoutes = require("./routes/authRoutes");
const userRoutes = require("./routes/userRoutes");
const adminAuthRoutes = require("./routes/adminAuthRoutes");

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

app.use(cors(corsOptions));
app.use(express.json());

// Root route
app.get("/", (req, res) => {
  res.status(200).json({
    status: "success",
    message: "Welcome to the CCDI Evaluation API",
    timestamp: new Date().toISOString(),
  });
});

// ✅ API Routes - Each mounted ONCE with clear paths
app.use("/api/auth", authRoutes);
app.use("/api/admin/auth", adminAuthRoutes);s
app.use("/api/questions", questionRoutes);
app.use("/api/assessments", assessmentRoutes); // Assessment taking routes (contains /evaluate-assessment, /get-evaluations/:userId)
app.use("/api/admin/evaluations", adminEvaluationRoutes); // Admin CRUD operations
app.use("/api/users", userRoutes);

// ✅ 404 Handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.method} ${req.path} not found`,
  });
});

mongoose
  .connect(process.env.MONGO_DB_URI)
  .then(() => {
    app.listen(PORT, HOST, () =>
      console.log(`✅ Server running on http://${HOST}:${PORT}`),
    );
  })
  .catch((err) => console.error("MongoDB connection error:", err));
