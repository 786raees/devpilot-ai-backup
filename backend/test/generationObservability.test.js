const assert = require("node:assert/strict");
const test = require("node:test");

const {
  requestProviderProject,
  createProviderCallBudget,
  runGenerationPhase,
  logGenerationDiagnostic,
} = require("../src/services/projectGenerationService");
const { createGenerationRunCollector } = require("../src/services/generationRunService");

function captureDiagnostics() {
  const events = [];
  const previous = { info: console.info, warn: console.warn, error: console.error };
  console.info = (...args) => {
    if (args[0] === "Generation diagnostic:") events.push(JSON.parse(args[1]));
  };
  console.warn = () => {};
  console.error = () => {};
  return {
    events,
    restore() {
      console.info = previous.info;
      console.warn = previous.warn;
      console.error = previous.error;
    },
  };
}

function providerResponse(content = { ok: true }, usage = undefined) {
  return {
    ok: true,
    json: async () => ({
      choices: [{ message: { content: JSON.stringify(content) } }],
      ...(usage ? { usage } : {}),
    }),
  };
}

test("successful provider attempts emit secret-free start/end diagnostics", async () => {
  const previousFetch = global.fetch;
  const capture = captureDiagnostics();
  global.fetch = async () => providerResponse();
  try {
    const callBudget = createProviderCallBudget("observability-success", 3);
    await requestProviderProject({ messages: [{ role: "user", content: "private prompt" }], apiKey: "not-a-real-key" }, "secret-key", {
      generationId: "observability-success",
      deadlineAt: Date.now() + 2000,
      callBudget,
    });
    const events = capture.events.filter((event) => event.phase === "initial-generation");
    assert.equal(events.length, 2);
    assert.deepEqual(events.map((event) => event.event), ["start", "end"]);
    assert.equal(events[0].scope, "provider-attempt");
    assert.equal(events[0].providerCallCount, 1);
    assert.equal(events[1].outcome, "success");
    assert.equal(events[1].attempt, 1);
    assert.equal(events[1].durationMs >= 0, true);
    assert.equal(JSON.stringify(events).includes("private prompt"), false);
    assert.equal(JSON.stringify(events).includes("secret-key"), false);
  } finally {
    global.fetch = previousFetch;
    capture.restore();
  }
});

test("the production provider diagnostic path can feed a bounded generation-run collector", async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => providerResponse();
  const collector = createGenerationRunCollector({ startedAt: new Date(1000) });
  try {
    await requestProviderProject({ messages: [{ role: "user", content: "private prompt" }] }, "secret-key", {
      generationId: "observability-collector",
      deadlineAt: Date.now() + 2000,
      callBudget: createProviderCallBudget("observability-collector", 3, collector),
    });
    const snapshot = collector.snapshot({ status: "completed", endedAt: new Date(2000) });
    assert.equal(snapshot.events.some((event) => event.kind === "provider" && event.outcome === "success"), true);
    assert.equal(JSON.stringify(snapshot).includes("private prompt"), false);
    assert.equal(JSON.stringify(snapshot).includes("secret-key"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("provider chat-completion usage is normalized into bounded attempt and generation diagnostics", async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => providerResponse({ ok: true }, {
    prompt_tokens: 1200,
    completion_tokens: 340,
    total_tokens: 1540,
    prompt_tokens_details: { cached_tokens: 80 },
    private_prompt: "must not persist",
  });
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "whole-project" });
  try {
    await requestProviderProject({ model: "gpt-6.1-sol", messages: [] }, "secret-key", {
      generationId: "observability-usage",
      phase: "staged-file-generation",
      deadlineAt: Date.now() + 2000,
      callBudget: createProviderCallBudget("observability-usage", 3, collector),
      providerDiagnosticContext: { batchIndex: 2 },
    });
    const snapshot = collector.snapshot({ status: "completed", endedAt: new Date(2000) });
    const attempt = snapshot.events.find((event) => event.scope === "provider-attempt" && event.event === "end");
    assert.deepEqual(attempt.providerUsage, {
      promptTokens: 1200,
      completionTokens: 340,
      totalTokens: 1540,
      cachedPromptTokens: 80,
    });
    assert.equal(attempt.model, "gpt-6.1-sol");
    assert.deepEqual(snapshot.summary.providerUsage, {
      promptTokens: 1200,
      completionTokens: 340,
      totalTokens: 1540,
      cachedPromptTokens: 80,
      measuredAttemptCount: 1,
    });
    assert.equal(JSON.stringify(snapshot).includes("private_prompt"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("missing usage is optional and failed provider usage is retained without raw response data", async () => {
  const previousFetch = global.fetch;
  const collector = createGenerationRunCollector({ startedAt: new Date(1000), strategy: "whole-project" });
  let call = 0;
  global.fetch = async () => {
    call += 1;
    if (call === 1) return providerResponse({ ok: true });
    return {
      ok: false,
      status: 400,
      headers: { get: () => null },
      json: async () => ({
        error: { type: "invalid_request_error", message: "private provider detail" },
        usage: { prompt_tokens: 50, completion_tokens: 4, total_tokens: 54 },
      }),
    };
  };
  try {
    await requestProviderProject({ model: "gpt-4.1-mini", messages: [] }, "secret-key", {
      generationId: "observability-usage-optional",
      deadlineAt: Date.now() + 2000,
      callBudget: createProviderCallBudget("observability-usage-optional", 3, collector),
    });
    const successSnapshot = collector.snapshot();
    const successAttempt = successSnapshot.events.find((event) => event.scope === "provider-attempt" && event.event === "end");
    assert.equal(successAttempt.providerUsage, null);

    await assert.rejects(requestProviderProject({ model: "gpt-4.1-mini", messages: [] }, "secret-key", {
      generationId: "observability-usage-optional",
      deadlineAt: Date.now() + 2000,
      callBudget: createProviderCallBudget("observability-usage-optional-failure", 3, collector),
    }));
    const failureSnapshot = collector.snapshot();
    const failureAttempt = failureSnapshot.events
      .filter((event) => event.scope === "provider-attempt" && event.event === "end")
      .at(-1);
    assert.deepEqual(failureAttempt.providerUsage, {
      promptTokens: 50,
      completionTokens: 4,
      totalTokens: 54,
      cachedPromptTokens: null,
    });
    assert.equal(JSON.stringify(failureSnapshot).includes("private provider detail"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("failed provider attempts emit a failure diagnostic", async () => {
  const previousFetch = global.fetch;
  const capture = captureDiagnostics();
  global.fetch = async () => ({
    ok: false,
    status: 500,
    headers: { get: () => null },
    json: async () => ({ error: { type: "server_error" } }),
  });
  try {
    await assert.rejects(requestProviderProject({}, "secret-key", {
      generationId: "observability-failure",
      deadlineAt: Date.now() + 2000,
      timeoutMs: 100,
      callBudget: createProviderCallBudget("observability-failure", 3),
    }));
    const end = capture.events.find((event) => event.phase === "initial-generation" && event.event === "end");
    assert.equal(end.outcome, "failure");
    assert.equal(end.providerCallCount, 1);
  } finally {
    global.fetch = previousFetch;
    capture.restore();
  }
});

test("retries share one provider-call counter across attempts", async () => {
  const previousFetch = global.fetch;
  const capture = captureDiagnostics();
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    if (calls === 1) return { ok: false, status: 429, headers: { get: () => "0" }, json: async () => ({ error: { type: "rate_limit_error" } }) };
    return providerResponse();
  };
  try {
    const callBudget = createProviderCallBudget("observability-retry", 3);
    await requestProviderProject({}, "secret-key", {
      generationId: "observability-retry",
      deadlineAt: Date.now() + 2000,
      callBudget,
    });
    const ends = capture.events.filter((event) => event.phase === "initial-generation" && event.event === "end");
    assert.deepEqual(ends.map((event) => event.providerCallCount), [1, 2]);
    assert.deepEqual(ends.map((event) => event.attempt), [1, 2]);
    assert.equal(ends[0].outcome, "failure");
    assert.equal(ends[1].outcome, "success");
  } finally {
    global.fetch = previousFetch;
    capture.restore();
  }
});

test("logical phase diagnostics report cancellation and budget exhaustion without extra calls", async () => {
  const previousFetch = global.fetch;
  const capture = captureDiagnostics();
  global.fetch = async () => { throw new Error("provider must not be called"); };
  try {
    await assert.rejects(runGenerationPhase({ generationId: "observability-budget", phase: "quality-repair", deadlineAt: Date.now() - 1 }, async () => {
      const error = new Error("budget");
      error.code = "GENERATION_BUDGET_EXHAUSTED";
      throw error;
    }), (error) => error.code === "GENERATION_BUDGET_EXHAUSTED");
    await assert.rejects(runGenerationPhase({ generationId: "observability-cancel", phase: "advisory-review", deadlineAt: Date.now() + 2000 }, async () => {
      const error = new Error("cancelled");
      error.code = "GENERATION_CANCELLED";
      throw error;
    }), (error) => error.code === "GENERATION_CANCELLED");
    const ends = capture.events.filter((event) => event.event === "end");
    assert.equal(ends.some((event) => event.outcome === "budget-exhausted"), true);
    assert.equal(ends.some((event) => event.outcome === "cancelled"), true);
  } finally {
    global.fetch = previousFetch;
    capture.restore();
  }
});

test("throwing diagnostic logging cannot replace the original generation error", async () => {
  const previousInfo = console.info;
  console.info = () => { throw new Error("diagnostic logger failed"); };
  const originalError = new Error("original generation failure");
  originalError.code = "PROVIDER_ERROR";
  try {
    await assert.rejects(
      runGenerationPhase({ generationId: "diagnostic-logger-failure", phase: "initial-generation", deadlineAt: Date.now() + 1000 }, async () => {
        throw originalError;
      }),
      (error) => error === originalError && error.code === "PROVIDER_ERROR",
    );
  } finally {
    console.info = previousInfo;
  }
});

test("a throwing custom diagnostic sink cannot replace generation diagnostics", () => {
  assert.doesNotThrow(() => logGenerationDiagnostic({
    generationId: "diagnostic-sink-failure",
    phase: "generation-strategy",
    event: "selected",
    strategy: "staged",
  }, {
    record() {
      throw new Error("diagnostic sink failed");
    },
  }));
});
