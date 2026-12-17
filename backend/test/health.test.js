const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");
const mongoose = require("mongoose");

const app = require("../src/app");

let server;
let baseUrl;
let originalReadyState;

test.before(async () => {
  originalReadyState = mongoose.connection.readyState;
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  mongoose.connection.readyState = originalReadyState;
  await new Promise((resolve) => server.close(resolve));
});

test("liveness remains successful while the API process is running", async () => {
  mongoose.connection.readyState = 0;

  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    message: "DevPilot API is running",
  });
});

test("readiness returns 200 when MongoDB is connected", async () => {
  mongoose.connection.readyState = 1;

  const response = await fetch(`${baseUrl}/api/ready`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    ready: true,
    message: "API and database are ready.",
  });
});

test("readiness returns 503 without leaking database details when disconnected", async () => {
  mongoose.connection.readyState = 0;

  const response = await fetch(`${baseUrl}/api/ready`);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.deepEqual(body, {
    success: false,
    ready: false,
    message: "API is running but the database is unavailable.",
  });
  assert.doesNotMatch(JSON.stringify(body), /mongodb|mongo_uri|password|secret|connection|string|econn|timeout/i);
});

test("readiness reflects a connection change after startup", async () => {
  mongoose.connection.readyState = 1;
  assert.equal((await fetch(`${baseUrl}/api/ready`)).status, 200);

  mongoose.connection.readyState = 0;
  assert.equal((await fetch(`${baseUrl}/api/ready`)).status, 503);
});
