const express = require("express");

const {
  signup,
  login,
  getCurrentUser,
  verifyEmail,
  resendVerification,
} = require("../controllers/authController");
const authMiddleware = require("../middleware/authMiddleware");

const router = express.Router();
const { requestPasswordReset, verifyPasswordResetOtp, resetPassword } = require("../controllers/passwordResetController");

router.post("/forgot-password", requestPasswordReset);
router.post("/verify-password-reset-otp", verifyPasswordResetOtp);
router.post("/reset-password", resetPassword);

// Signup
router.post("/signup", signup);

// Login
router.post("/login", login);
router.get("/me", authMiddleware, getCurrentUser);

// Verify email
router.post("/verify-email", verifyEmail);

// Resend verification code
router.post("/resend-verification", resendVerification);

module.exports = router;
