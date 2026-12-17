const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");

const mongoose = require("mongoose");

const databaseModulePath = path.resolve(__dirname, "../src/config/database.js");

const withDatabaseModule = async ({ env = {}, connect, readyState = 0 }, callback) => {
  const originalEnv = {
    MONGO_URI: process.env.MONGO_URI,
    MONGO_DB_NAME: process.env.MONGO_DB_NAME,
    MONGO_SERVER_SELECTION_TIMEOUT_MS: process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS,
  };
  const originalConnect = mongoose.connect;
  const originalReadyState = mongoose.connection.readyState;

  try {
    process.env.MONGO_URI = env.MONGO_URI || "mongodb://synthetic.invalid/app";
    if (env.MONGO_DB_NAME === undefined) delete process.env.MONGO_DB_NAME;
    else process.env.MONGO_DB_NAME = env.MONGO_DB_NAME;
    if (env.MONGO_SERVER_SELECTION_TIMEOUT_MS === undefined) delete process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS;
    else process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS = env.MONGO_SERVER_SELECTION_TIMEOUT_MS;

    mongoose.connection.readyState = readyState;
    mongoose.connect = connect;
    delete require.cache[databaseModulePath];
    const connectDB = require(databaseModulePath);
    return await callback(connectDB);
  } finally {
    delete require.cache[databaseModulePath];
    mongoose.connect = originalConnect;
    mongoose.connection.readyState = originalReadyState;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

test("passes the configured MongoDB database name to mongoose", async () => {
  const calls = [];
  await withDatabaseModule({
    env: { MONGO_DB_NAME: "devpilot_test", MONGO_SERVER_SELECTION_TIMEOUT_MS: "4321" },
    connect: async (uri, options) => {
      calls.push({ uri, options });
      return mongoose.connection;
    },
  }, async (connectDB) => {
    await connectDB();
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].uri, "mongodb://synthetic.invalid/app");
  assert.equal(calls[0].options.dbName, "devpilot_test");
  assert.equal(calls[0].options.serverSelectionTimeoutMS, 4321);
});

test("defaults to the devpilot database when MONGO_DB_NAME is absent", async () => {
  let options;
  await withDatabaseModule({
    connect: async (_uri, receivedOptions) => {
      options = receivedOptions;
      return mongoose.connection;
    },
  }, async (connectDB) => {
    await connectDB();
  });

  assert.equal(options.dbName, "devpilot");
  assert.equal(options.serverSelectionTimeoutMS, 10000);
});

test("reuses an established connection without calling mongoose.connect again", async () => {
  let connectCalls = 0;
  await withDatabaseModule({
    connect: async () => {
      connectCalls += 1;
      mongoose.connection.readyState = 1;
      return mongoose.connection;
    },
  }, async (connectDB) => {
    await connectDB();
    await connectDB();
  });

  assert.equal(connectCalls, 1);
});

test("reconnects after the active connection is explicitly disconnected", async () => {
  let connectCalls = 0;
  await withDatabaseModule({
    connect: async () => {
      connectCalls += 1;
      mongoose.connection.readyState = 1;
      return mongoose.connection;
    },
  }, async (connectDB) => {
    await connectDB();
    mongoose.connection.readyState = 0;
    await connectDB();
  });

  assert.equal(connectCalls, 2);
});

test("resets the shared promise after a failed connection so retry remains possible", async () => {
  let connectCalls = 0;
  await withDatabaseModule({
    connect: async () => {
      connectCalls += 1;
      if (connectCalls === 1) throw new Error("synthetic connection failure");
      mongoose.connection.readyState = 1;
      return mongoose.connection;
    },
  }, async (connectDB) => {
    await assert.rejects(connectDB(), /synthetic connection failure/);
    await connectDB();
  });

  assert.equal(connectCalls, 2);
});
