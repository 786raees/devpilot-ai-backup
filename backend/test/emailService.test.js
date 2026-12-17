const assert = require("node:assert/strict");
const test = require("node:test");

const emailService = require("../src/services/emailService");

const ENV_KEYS = ["BREVO_API_KEY", "EMAIL_FROM"];
const originalFetch = global.fetch;
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function configure() {
  process.env.BREVO_API_KEY = "test-only-brevo-key";
  process.env.EMAIL_FROM = "DevPilot <techsolutionspk@outlook.com>";
}

function restore() {
  global.fetch = originalFetch;
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
}

test.afterEach(restore);

test("verification and password-reset emails use Brevo with the configured sender", async () => {
  configure();
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url, options, body: JSON.parse(options.body) });
    return { ok: true, status: 201 };
  };

  await emailService.sendVerificationEmail({ recipient: "verify@example.invalid", name: "Test", verificationCode: "123456", expiresInMinutes: 10 });
  const resetResult = await emailService.sendPasswordResetEmail({ recipient: "reset@example.invalid", name: "Test", otp: "654321", expiresInMinutes: 10 });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(requests[0].options.method, "POST");
  assert.equal(requests[0].options.headers["api-key"], "test-only-brevo-key");
  assert.deepEqual(requests[0].body.sender, { name: "DevPilot", email: "techsolutionspk@outlook.com" });
  assert.deepEqual(requests[0].body.to, [{ email: "verify@example.invalid" }]);
  assert.match(requests[0].body.htmlContent, /123456/);
  assert.match(requests[0].body.textContent, /123456/);
  assert.deepEqual(requests[1].body.sender, requests[0].body.sender);
  assert.deepEqual(requests[1].body.to, [{ email: "reset@example.invalid" }]);
  assert.equal(resetResult.accepted, true);
});

test("missing Brevo API key fails before making a request", async () => {
  configure();
  delete process.env.BREVO_API_KEY;
  let called = false;
  global.fetch = async () => { called = true; };

  await assert.rejects(
    emailService.sendVerificationEmail({ recipient: "test@example.invalid", name: "Test", verificationCode: "123456", expiresInMinutes: 10 }),
    (error) => error.code === "BREVO_CONFIG_ERROR" && /BREVO_API_KEY/.test(error.message),
  );
  assert.equal(called, false);
});

test("Brevo rejection exposes only sanitized HTTP status details", async () => {
  configure();
  global.fetch = async () => ({ ok: false, status: 401, json: async () => ({ message: "private provider detail" }) });

  await assert.rejects(
    emailService.sendPasswordResetEmail({ recipient: "test@example.invalid", name: "Test", otp: "123456", expiresInMinutes: 10 }),
    (error) => error.code === "BREVO_API_ERROR"
      && error.statusCode === 401
      && /HTTP status 401/.test(error.message)
      && !/private provider detail|test-only-brevo-key/.test(error.message),
  );
});

test("network failures and aborted requests are classified safely", async () => {
  configure();
  global.fetch = async () => { throw new Error("private network detail"); };
  await assert.rejects(
    emailService.sendVerificationEmail({ recipient: "test@example.invalid", name: "Test", verificationCode: "123456", expiresInMinutes: 10 }),
    (error) => error.code === "BREVO_NETWORK_ERROR" && !/private network detail/.test(error.message),
  );

  global.fetch = async (_url, options) => {
    options.signal.addEventListener("abort", () => {});
    throw Object.assign(new Error("aborted"), { name: "AbortError" });
  };
  await assert.rejects(
    emailService.sendPasswordResetEmail({ recipient: "test@example.invalid", name: "Test", otp: "123456", expiresInMinutes: 10 }),
    (error) => error.code === "BREVO_TIMEOUT",
  );
});

test("safe error diagnostics never expose provider credentials", () => {
  const safe = emailService.getSafeEmailError({ code: "BREVO_API_ERROR", statusCode: 401, message: "private provider detail", apiKey: "private key" });
  assert.deepEqual(safe, { code: "BREVO_API_ERROR", reason: "Brevo rejected the transactional email request", httpStatus: 401 });
  assert.doesNotMatch(JSON.stringify(safe), /private provider detail|private key/);
});
