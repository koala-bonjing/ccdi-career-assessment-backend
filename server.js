const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
require("dotenv").config();

//const assessmentRoutes = require("./routes/evaluationRoutes");
//const adminEvaluationRoutes = require("./routes/userEvaluationRoutes");
//const questionRoutes = require("./routes/questionRoutes");
//const authRoutes = require("./routes/authRoutes");
//const userRoutes = require("./routes/userRoutes");
//const adminAuthRoutes = require("./routes/adminAuthRoutes");

const app = express();
const PORT = process.env.PORT || 4000;
const HOST = process.env.HOST || "0.0.0.0";

const allowedOrigins = [
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:3000",
  "https://ccdi-career-assestment.vercel.app",
  "https://ccdi-admin-phi.vercel.app",
  "https://ccdi-career-assestment.vercel.app",
];

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow server-to-server requests (no origin) and listed origins
      if (!origin || allowedOrigins.includes(origin))
        return callback(null, true);
      callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
    optionsSuccessStatus: 200,
  }),
);

// Handle preflight for all routes
app.options("*", cors());

app.use(express.json());

app.get("/", (req, res) => {
  res.status(200).json({
    status: "success",
    message: "Welcome to the CCDI Evaluation API",
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/auth", authRoutes);
//app.use("/api/admin/auth", adminAuthRoutes);
app.use("/api/questions", questionRoutes);
app.use("/api/assessments", assessmentRoutes);
app.use("/api/admin/evaluations", adminEvaluationRoutes);
app.use("/api/users", userRoutes);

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
