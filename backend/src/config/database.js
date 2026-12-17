const mongoose = require("mongoose");

let connectionPromise = null;
let hasLoggedConnection = false;

const connectDB = async () => {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  // A resolved connection promise can outlive an explicit disconnect. Do not
  // return that stale promise when the connection must be established again.
  if (mongoose.connection.readyState === 0 && connectionPromise) {
    connectionPromise = null;
  }

  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI is not configured");
  }

  if (!connectionPromise) {
    connectionPromise = mongoose
      .connect(process.env.MONGO_URI, {
        dbName: process.env.MONGO_DB_NAME || "devpilot",
        serverSelectionTimeoutMS: Number(
          process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS || 10000
        ),
      })
      .catch((error) => {
        connectionPromise = null;
        throw error;
      });
  }

  await connectionPromise;

  if (!hasLoggedConnection) {
    console.log("MongoDB connected successfully");
    hasLoggedConnection = true;
  }

  return mongoose.connection;
};

const isDatabaseConnected = () => mongoose.connection.readyState === 1;

connectDB.isDatabaseConnected = isDatabaseConnected;

module.exports = connectDB;
