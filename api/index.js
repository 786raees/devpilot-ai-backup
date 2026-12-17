const { setGenerationRuntimeTarget } = require("../backend/src/config/generation");

setGenerationRuntimeTarget("hosted");

module.exports = require("../backend/src/app.js");
