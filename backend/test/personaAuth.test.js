const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const bcrypt = require("bcryptjs");

const controllerPath = path.resolve(__dirname, "../src/controllers/authController.js");
const users = new Map();
let sentVerification;

function query(value) {
  const promise = Promise.resolve(value);
  promise.select = () => promise;
  return promise;
}

class FakeUser {
  constructor(fields) {
    Object.assign(this, fields);
    this._id = `user-${users.size + 1}`;
  }

  async save() {
    users.set(this.email, this);
    return this;
  }

  static findOne(filter) {
    return query(users.get(filter.email) || null);
  }

  static findById(id) {
    return query([...users.values()].find((user) => user._id === id) || null);
  }

  static get collection() {
    return {
      findOne: async (filter) => {
        const user = users.get(filter.email);
        return user ? { isEmailVerified: user.isEmailVerified } : null;
      },
    };
  }
}

const emailService = {
  async sendVerificationEmail(message) {
    sentVerification = message;
  },
};

const originalLoad = Module._load;
Module._load = function loadAuthMocks(request, parent, isMain) {
  if (parent?.filename === controllerPath && request === "../models/User") return FakeUser;
  if (parent?.filename === controllerPath && request === "../services/emailService") return emailService;
  return originalLoad.call(this, request, parent, isMain);
};
process.env.JWT_SECRET = "persona-auth-test-secret";
const { signup, verifyEmail, login, getCurrentUser } = require(controllerPath);
Module._load = originalLoad;

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function createVerifiedUser(userType, email) {
  const signupResponse = response();
  await signup({ body: { name: "Persona User", email, password: "password123", userType } }, signupResponse);
  assert.equal(signupResponse.statusCode, 201);
  const verifyResponse = response();
  await verifyEmail({ body: { email, code: sentVerification.verificationCode } }, verifyResponse);
  assert.equal(verifyResponse.statusCode, 200);
  assert.equal(verifyResponse.body.user.userType, userType);
  return users.get(email);
}

test("all valid personas persist through signup, verification, login, and /auth/me", async () => {
  for (const [index, userType] of ["non-technical", "designer", "technical"].entries()) {
    const email = `persona-${index}@example.com`;
    const user = await createVerifiedUser(userType, email);
    assert.equal(user.userType, userType);

    const loginResponse = response();
    await login({ body: { email, password: "password123", userType: "technical" } }, loginResponse);
    assert.equal(loginResponse.statusCode, 200);
    assert.equal(loginResponse.body.user.userType, userType);

    const currentUserResponse = response();
    await getCurrentUser({ userId: user._id }, currentUserResponse);
    assert.equal(currentUserResponse.statusCode, 200);
    assert.equal(currentUserResponse.body.user.userType, userType);
  }
});

test("signup rejects missing and invalid persona values", async () => {
  for (const userType of [undefined, "admin", "Technical"]) {
    const signupResponse = response();
    await signup({ body: { name: "Invalid Persona", email: `invalid-${String(userType)}@example.com`, password: "password123", userType } }, signupResponse);
    assert.equal(signupResponse.statusCode, 400);
    assert.equal(users.has(`invalid-${String(userType)}@example.com`), false);
  }
});
