const path = require("path");
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const dotenv = require("dotenv");

dotenv.config({ quiet: true });
dotenv.config({ path: path.resolve(__dirname, "../.env"), quiet: true });

const connectDB = require("./config/database");
const isDatabaseConnected = connectDB.isDatabaseConnected;
const authRoutes = require("./routes/authRoutes");
const projectRoutes = require("./routes/projectRoutes");
const assetRoutes = require("./routes/assetRoutes");
const subscriptionRoutes = require("./routes/subscriptionRoutes");
const cloudinaryService = require("./services/cloudinaryService");
const authMiddleware = require("./middleware/authMiddleware");

const app = express();

const getAllowedOrigins = () => {
  const configuredOrigins = process.env.CLIENT_URL
    ? process.env.CLIENT_URL.split(",")
    : [];

  const isLocalDevelopment =
    (!process.env.NODE_ENV || process.env.NODE_ENV === "development") &&
    !process.env.VERCEL;

  if (isLocalDevelopment) {
    configuredOrigins.push("http://localhost:5173", "http://localhost:5174");
  }

  return configuredOrigins.map((origin) => origin.trim()).filter(Boolean);
};

const corsOptions = {
  origin(origin, callback) {
    if (!origin || getAllowedOrigins().includes(origin)) {
      return callback(null, true);
    }

    return callback(null, false);
  },
  credentials: true,
};

const requireDatabase = async (req, res, next) => {
  try {
    await connectDB();
    return next();
  } catch (error) {
    console.error("Database connection failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Server error.",
    });
  }
};

app.use(cors(corsOptions));
app.use((req, res, next) => {
  express.json()(req, res, (error) => {
    if (error && /^\/api\/auth\/(forgot-password|verify-password-reset-otp|reset-password)\/?$/.test(req.path)) {
      return res.status(error.status === 413 ? 413 : 400).json({
        success: false,
        message: "Invalid request body.",
      });
    }
    return next(error);
  });
});
app.use(cookieParser());

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "DevPilot API is running",
  });
});

app.get("/api/ready", (req, res) => {
  if (!isDatabaseConnected()) {
    return res.status(503).json({
      success: false,
      ready: false,
      message: "API is running but the database is unavailable.",
    });
  }

  return res.json({
    success: true,
    ready: true,
    message: "API and database are ready.",
  });
});

app.use("/api/auth", requireDatabase, authRoutes);
app.use("/api/subscriptions", authMiddleware, requireDatabase, subscriptionRoutes);
app.use("/api/projects", requireDatabase, authMiddleware, projectRoutes);
app.use("/api/assets", authMiddleware, (req, res, next) => {
  if (req.method === "POST" && !cloudinaryService.isConfigured()) {
    return res.status(503).json({ success: false, message: "File uploads are not configured on this server." });
  }
  return requireDatabase(req, res, next);
}, assetRoutes);

module.exports = app;
