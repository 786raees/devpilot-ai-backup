const dns = require("node:dns");

dns.setServers(["8.8.8.8"]);

const dotenv = require("dotenv");

dotenv.config({ quiet: true });

const {
  setGenerationRuntimeTarget,
  getLocalGenerationHttpRequestTimeoutMs,
} = require("./config/generation");
setGenerationRuntimeTarget("local");

const app = require("./app");
const connectDB = require("./config/database");
const { getGenerationBudgetMs } = require("./services/projectGenerationService");

const PORT = process.env.PORT || 5000;

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`DevPilot API running on port ${PORT}`);
});
server.requestTimeout = getLocalGenerationHttpRequestTimeoutMs(getGenerationBudgetMs());

connectDB().catch((error) => {
  console.error("MongoDB connection failed:", error.message);
});
