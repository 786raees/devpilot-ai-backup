const { parentPort, workerData } = require("node:worker_threads");
const { buildFrontendGraph } = require("./frontendBuildabilityService");

if (workerData?.type === "frontend-buildability" && parentPort) {
  buildFrontendGraph(workerData.files, workerData.options)
    .then((result) => parentPort.postMessage({ ok: true, result }))
    .catch((error) => parentPort.postMessage({
      ok: false,
      error: {
        code: error?.code || "FRONTEND_BUILD_CHECK_FAILED",
        message: typeof error?.message === "string" ? error.message : "Frontend compile check failed.",
        diagnostics: Array.isArray(error?.diagnostics) ? error.diagnostics : [],
      },
    }));
}
