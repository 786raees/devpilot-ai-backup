const BREVO_EMAIL_API_URL = "https://api.brevo.com/v3/smtp/email";
const BREVO_REQUEST_TIMEOUT_MS = 15000;

const getSafeEmailError = (error) => {
  const reasons = {
    BREVO_CONFIG_ERROR: "Email service configuration is missing or invalid",
    BREVO_API_ERROR: "Brevo rejected the transactional email request",
    BREVO_NETWORK_ERROR: "Brevo API network request failed",
    BREVO_TIMEOUT: "Brevo API request timed out",
  };
  const code = Object.hasOwn(reasons, error?.code) ? error.code : "UNKNOWN";
  return {
    code,
    reason: reasons[code] || "Email delivery failed",
    ...(Number.isInteger(error?.statusCode) ? { httpStatus: error.statusCode } : {}),
  };
};

const createEmailError = (message, code, statusCode) => {
  const error = new Error(message);
  error.code = code;
  if (Number.isInteger(statusCode)) error.statusCode = statusCode;
  return error;
};

const parseSender = (value) => {
  const sender = String(value || "").trim();
  const named = sender.match(/^\s*["']?([^<>"']+?)["']?\s*<([^<>]+)>\s*$/);
  const email = named ? named[2].trim() : sender;
  const name = named ? named[1].trim() : "DevPilot";
  if (!email || !/^\S+@\S+\.\S+$/.test(email) || !name) {
    throw createEmailError("EMAIL_FROM must contain a valid sender email address.", "BREVO_CONFIG_ERROR");
  }
  return { name, email };
};

const getBrevoConfig = () => {
  if (!process.env.BREVO_API_KEY) {
    throw createEmailError("BREVO_API_KEY is not configured.", "BREVO_CONFIG_ERROR");
  }
  if (!process.env.EMAIL_FROM) {
    throw createEmailError("EMAIL_FROM is not configured.", "BREVO_CONFIG_ERROR");
  }
  return { apiKey: process.env.BREVO_API_KEY, sender: parseSender(process.env.EMAIL_FROM) };
};

const sendBrevoEmail = async ({ recipient, subject, html, text }) => {
  const { apiKey, sender } = getBrevoConfig();
  if (typeof fetch !== "function") {
    throw createEmailError("The built-in fetch API is unavailable.", "BREVO_CONFIG_ERROR");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), BREVO_REQUEST_TIMEOUT_MS);
  try {
    let response;
    try {
      response = await fetch(BREVO_EMAIL_API_URL, {
        method: "POST",
        headers: {
          "api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          sender,
          to: [{ email: recipient }],
          subject,
          htmlContent: html,
          textContent: text,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      if (error?.name === "AbortError") {
        throw createEmailError("Brevo API request timed out.", "BREVO_TIMEOUT");
      }
      throw createEmailError("Brevo API network request failed.", "BREVO_NETWORK_ERROR");
    }

    if (!response.ok) {
      const statusMessage = response.status === 401 || response.status === 403
        ? "Brevo authentication was rejected."
        : response.status === 429
          ? "Brevo rate-limited the request."
          : response.status >= 500
            ? "Brevo reported a server error."
            : "Brevo rejected the email request.";
      throw createEmailError(`${statusMessage} HTTP status ${response.status}.`, "BREVO_API_ERROR", response.status);
    }

    return { accepted: true };
  } finally {
    clearTimeout(timeout);
  }
};

const escapeHtml = (value) => {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
};

const buildVerificationEmail = ({ name, verificationCode, expiresInMinutes }) => {
  const safeName = escapeHtml(name || "there");
  const safeCode = escapeHtml(verificationCode);
  const safeExpiry = escapeHtml(expiresInMinutes);

  return {
    subject: "Verify your DevPilot AI account",
    text: [
      `Hello ${name || "there"},`,
      "",
      "Welcome to DevPilot AI by CodeNova.",
      "",
      `Your 6-digit verification code is: ${verificationCode}`,
      "",
      `This code will expire in ${expiresInMinutes} minutes.`,
      "",
      "Enter this code on the DevPilot AI email verification page to finish creating your account.",
      "",
      "If you did not create this account, you can ignore this email.",
      "",
      "CodeNova",
      "DevPilot AI",
    ].join("\n"),
    html: `
      <div style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;color:#111111;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#f5f5f5;">
          <tr>
            <td align="center" style="padding:32px 16px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;border-collapse:collapse;background:#ffffff;border:1px solid #dfdfdf;border-radius:12px;overflow:hidden;">
                <tr>
                  <td style="padding:28px 30px 18px;border-bottom:1px solid #eeeeee;">
                    <div style="font-size:13px;line-height:1.2;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#111111;">CodeNova</div>
                    <div style="margin-top:6px;font-size:22px;line-height:1.25;font-weight:700;color:#111111;">DevPilot AI email verification</div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:28px 30px 30px;">
                    <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#333333;">Hello ${safeName},</p>
                    <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#333333;">Use this 6-digit code to verify your email address and finish creating your DevPilot AI account.</p>
                    <div style="margin:24px 0;padding:18px 20px;border:1px solid #111111;border-radius:10px;background:#fafafa;text-align:center;">
                      <div style="font-family:Consolas,Menlo,monospace;font-size:34px;line-height:1.1;font-weight:700;letter-spacing:10px;color:#111111;">${safeCode}</div>
                    </div>
                    <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#555555;">This code expires in ${safeExpiry} minutes. Request a new code if it expires.</p>
                    <p style="margin:0;font-size:13px;line-height:1.6;color:#777777;">If you did not create this account, you can ignore this email.</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </div>
    `,
  };
};

const sendVerificationEmail = async ({
  recipient,
  name,
  verificationCode,
  expiresInMinutes,
}) => {
  const message = buildVerificationEmail({
    name,
    verificationCode,
    expiresInMinutes,
  });

  await sendBrevoEmail({
    recipient,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
};

const sendPasswordResetEmail = async ({ recipient, name, otp, expiresInMinutes }) => {
  const text = `Hello ${name || "there"},\n\nYour DevPilot AI password reset code is: ${otp}\n\nThis code expires in ${expiresInMinutes} minutes. Enter it on the password reset page.\n\nIf you did not request a password reset, ignore this email. Your password has not changed.`;
  return sendBrevoEmail({
    recipient,
    subject: "Reset your DevPilot AI password",
    text,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:560px;padding:30px"><h1>DevPilot AI password reset</h1><p>Hello ${escapeHtml(name || "there")},</p><p>Your password reset code is:</p><p style="font-size:30px;letter-spacing:6px;font-weight:bold">${escapeHtml(otp)}</p><p>This code expires in ${escapeHtml(expiresInMinutes)} minutes. Enter it on the password reset page.</p><p>If you did not request a password reset, ignore this email. Your password has not changed.</p></div>`,
  });
};

module.exports = {
  sendVerificationEmail,
  sendPasswordResetEmail,
  getSafeEmailError,
};
