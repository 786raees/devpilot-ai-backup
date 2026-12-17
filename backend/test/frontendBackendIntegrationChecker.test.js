const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { collectFrontendRequestFacts } = require("../src/generation/validators/frontendQualityValidator");
const {
  collectFrontendBackendIntegrationEvidence,
  compareRoutePath,
  reconcileFrontendRequests,
} = require("../src/generation/verification/frontendBackendIntegrationChecker");

function frontendProject(app, extraFiles = []) {
  return [
    {
      path: "frontend/src/main.jsx",
      content: 'import { createRoot } from "react-dom/client"; import App from "./App.jsx"; createRoot(document.getElementById("root")).render(<App />);',
    },
    { path: "frontend/src/App.jsx", content: app },
    ...extraFiles,
  ];
}

function request(overrides = {}) {
  return {
    method: "GET",
    path: "/api/events",
    filePath: "frontend/src/App.jsx",
    componentName: "App",
    renderedName: "App",
    sourceType: "fetch",
    handlerType: "inline",
    ...overrides,
  };
}

function route(overrides = {}) {
  return {
    method: "GET",
    path: "/api/events",
    routeFile: "backend/src/routes/events.js",
    mountFiles: ["backend/src/app.js"],
    status: "implemented",
    ...overrides,
  };
}

function reconcile(requests, routes, absenceComplete = true, frontendAmbiguities = []) {
  return reconcileFrontendRequests(
    { requests, ambiguities: frontendAmbiguities, complete: frontendAmbiguities.length === 0 },
    { routes, ambiguities: [], absenceComplete, absenceDiagnostics: absenceComplete ? [] : [{ reason: "unverified_executable_local_import" }] },
  );
}

test("extracts literal inline fetch GET and POST requests from rendered JSX handlers", () => {
  const evidence = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      return <main>
        <button onClick={() => fetch("/api/events")}>Load</button>
        <form onSubmit={async () => { await fetch("/api/events", { method: "POST" }); }} />
      </main>;
    }
  `), "frontend/src/main.jsx");

  assert.equal(evidence.complete, true);
  assert.deepEqual(evidence.requests.map(({ method, path, sourceType, handlerType }) => ({ method, path, sourceType, handlerType })), [
    { method: "GET", path: "/api/events", sourceType: "fetch", handlerType: "inline" },
    { method: "POST", path: "/api/events", sourceType: "fetch", handlerType: "inline" },
  ]);
  assert.ok(evidence.requests.every((item) => item.filePath === "frontend/src/App.jsx" && item.componentName === "App"));
});

test("extracts direct default and namespace Axios methods from rendered handlers", () => {
  const evidence = collectFrontendRequestFacts(frontendProject(`
    import axios from "axios";
    import * as axiosNamespace from "axios";
    export default function App() {
      return <main>
        <button onClick={() => axios.get("/api/events")}>Get</button>
        <button onClick={() => axiosNamespace.post("/api/events")}>Post</button>
      </main>;
    }
  `), "frontend/src/main.jsx");

  assert.equal(evidence.complete, true);
  assert.deepEqual(evidence.requests.map(({ method, sourceType }) => ({ method, sourceType })), [
    { method: "GET", sourceType: "axios" },
    { method: "POST", sourceType: "axios" },
  ]);
});

test("extracts a one-hop same-file named handler directly attached to rendered JSX", () => {
  const evidence = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      async function handleSubmit() {
        const response = await fetch("/api/events", { method: "POST" });
        return response;
      }
      return <form onSubmit={handleSubmit} />;
    }
  `), "frontend/src/main.jsx");

  assert.equal(evidence.complete, true);
  assert.equal(evidence.requests.length, 1);
  assert.equal(evidence.requests[0].handlerType, "named");
  assert.equal(evidence.requests[0].handlerName, "handleSubmit");
  assert.equal(evidence.requests[0].method, "POST");
});

test("component-local bindings prevent fallback to an unrelated module handler", () => {
  const parameterShadow = collectFrontendRequestFacts(frontendProject(`
    function handleClick() { return fetch("/api/wrong-parameter"); }
    export default function App(handleClick) { return <button onClick={handleClick}>Load</button>; }
  `), "frontend/src/main.jsx");
  assert.deepEqual(parameterShadow.requests, []);
  assert.ok(parameterShadow.ambiguities.some((item) => item.code === "UNRESOLVED_EVENT_HANDLER"));

  const declarationShadow = collectFrontendRequestFacts(frontendProject(`
    function handleClick() { return fetch("/api/wrong-declaration"); }
    export default function App() {
      const handleClick = enabled ? firstHandler : secondHandler;
      return <button onClick={handleClick}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(declarationShadow.requests, []);
  assert.ok(declarationShadow.ambiguities.some((item) => item.code === "UNRESOLVED_EVENT_HANDLER"));
});

test("variable handlers must initialize before JSX return while function declarations remain hoisted", () => {
  const initializedAfterReturn = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      return <button onClick={handle}>Load</button>;
      const handle = () => fetch("/api/unreachable-handler");
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(initializedAfterReturn.requests, []);
  assert.equal(initializedAfterReturn.complete, false);
  assert.ok(initializedAfterReturn.ambiguities.some((item) => item.code === "UNRESOLVED_EVENT_HANDLER"));

  const initializedBeforeReturn = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      const arrowHandler = () => fetch("/api/arrow");
      const expressionHandler = function () { return fetch("/api/expression"); };
      return <main>
        <button onClick={arrowHandler}>Arrow</button>
        <button onClick={expressionHandler}>Expression</button>
      </main>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(initializedBeforeReturn.requests.map((item) => item.path), ["/api/arrow", "/api/expression"]);

  const hoistedDeclaration = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      return <button onClick={handle}>Load</button>;
      function handle() { return fetch("/api/hoisted"); }
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(hoistedDeclaration.requests.map((item) => item.path), ["/api/hoisted"]);
});

test("a top-level throw before JSX return makes rendered request evidence inconclusive", () => {
  const thrownBeforeReturn = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      const handle = () => fetch("/api/never-rendered");
      throw new Error("stop");
      return <button onClick={handle}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(thrownBeforeReturn.requests, []);
  assert.equal(thrownBeforeReturn.complete, false);
  assert.ok(thrownBeforeReturn.ambiguities.some((item) => item.code === "COMPONENT_RETURN_UNSUPPORTED"));

  const validReturn = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      const handle = () => fetch("/api/rendered");
      return <button onClick={handle}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(validReturn.requests.map((item) => item.path), ["/api/rendered"]);

  const unreachableThrow = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      const handle = () => fetch("/api/rendered-before-throw");
      return <button onClick={handle}>Load</button>;
      throw new Error("unreachable");
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(unreachableThrow.requests.map((item) => item.path), ["/api/rendered-before-throw"]);

  const reconciliation = reconcileFrontendRequests(thrownBeforeReturn, {
    routes: [],
    ambiguities: [],
    complete: true,
    absenceComplete: true,
    absenceDiagnostics: [],
  });
  assert.equal(reconciliation.some((item) => ["missing", "method_mismatch"].includes(item.status)), false);
  assert.ok(reconciliation.some((item) => item.status === "inconclusive_frontend"));
});

test("unconditional throws in bare and labeled wrappers make rendered request evidence inconclusive", () => {
  const bareBlockThrow = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      const handle = () => fetch("/api/block-never-rendered");
      {
        throw new Error("stop");
      }
      return <button onClick={handle}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(bareBlockThrow.requests, []);
  assert.equal(bareBlockThrow.complete, false);
  assert.ok(bareBlockThrow.ambiguities.some((item) => item.code === "COMPONENT_RETURN_UNSUPPORTED"));

  const labeledThrow = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      const handle = () => fetch("/api/labeled-never-rendered");
      stop: throw new Error("stop");
      return <button onClick={handle}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(labeledThrow.requests, []);
  assert.equal(labeledThrow.complete, false);

  const nestedFunctionThrow = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      {
        function unused() {
          throw new Error("not executed");
        }
      }
      const handle = () => fetch("/api/nested-function-is-not-a-throw");
      return <button onClick={handle}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(nestedFunctionThrow.requests.map((item) => item.path), ["/api/nested-function-is-not-a-throw"]);
  assert.equal(nestedFunctionThrow.complete, true);

  const validBareBlock = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      {
        const marker = "valid";
      }
      const handle = () => fetch("/api/valid-after-block");
      return <button onClick={handle}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(validBareBlock.requests.map((item) => item.path), ["/api/valid-after-block"]);

  const throwAfterReturn = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      const handle = () => fetch("/api/valid-before-block-throw");
      return <button onClick={handle}>Load</button>;
      {
        throw new Error("unreachable");
      }
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(throwAfterReturn.requests.map((item) => item.path), ["/api/valid-before-block-throw"]);

  const reconciliation = reconcileFrontendRequests(bareBlockThrow, {
    routes: [],
    ambiguities: [],
    complete: true,
    absenceComplete: true,
    absenceDiagnostics: [],
  });
  assert.equal(reconciliation.some((item) => ["missing", "method_mismatch"].includes(item.status)), false);
  assert.ok(reconciliation.some((item) => item.status === "inconclusive_frontend"));
});

test("requests after unconditional handler termination are not extracted", () => {
  const afterReturn = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      function handleClick() { return; fetch("/api/after-return"); }
      return <button onClick={handleClick}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(afterReturn.requests, []);

  const afterThrow = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      function handleClick() { throw new Error("stop"); fetch("/api/after-throw"); }
      return <button onClick={handleClick}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(afterThrow.requests, []);

  const conditionalReturn = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      function handleClick() { if (disabled) return; fetch("/api/conditional"); }
      return <button onClick={handleClick}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(conditionalReturn.requests, []);
  assert.ok(conditionalReturn.ambiguities.some((item) => item.code === "UNSUPPORTED_REQUEST_CONTROL_FLOW"));
});

test("excludes requests in imported-unused and same-file unused components or handlers", () => {
  const evidence = collectFrontendRequestFacts(frontendProject(`
    import Active from "./Active.jsx";
    import Unused from "./Unused.jsx";
    function UnusedLocal() { return <button onClick={() => fetch("/api/local-unused")}>Unused</button>; }
    function unusedHandler() { return fetch("/api/handler-unused"); }
    export default function App() { return <Active />; }
  `, [
    { path: "frontend/src/Active.jsx", content: 'export default function Active(){return <button onClick={() => fetch("/api/active")}>Active</button>}' },
    { path: "frontend/src/Unused.jsx", content: 'export default function Unused(){return <button onClick={() => fetch("/api/imported-unused")}>Unused</button>}' },
  ]), "frontend/src/main.jsx");

  assert.deepEqual(evidence.requests.map((item) => item.path), ["/api/active"]);
  assert.equal(evidence.requests[0].filePath, "frontend/src/Active.jsx");
});

test("computed URLs and general helper chains remain inconclusive", () => {
  const computed = collectFrontendRequestFacts(frontendProject(`
    export default function App(){ const id = 42; return <button onClick={() => fetch(\`/api/items/\${id}\`)}>Load</button>; }
  `), "frontend/src/main.jsx");
  assert.equal(computed.requests.length, 0);
  assert.ok(computed.ambiguities.some((item) => item.code === "DYNAMIC_REQUEST_URL"));

  const helper = collectFrontendRequestFacts(frontendProject(`
    function loadEvents(){ return fetch("/api/events"); }
    export default function App(){ return <button onClick={() => loadEvents()}>Load</button>; }
  `), "frontend/src/main.jsx");
  assert.equal(helper.requests.length, 0);
  assert.ok(helper.ambiguities.some((item) => item.code === "UNSUPPORTED_REQUEST_HELPER_CHAIN"));
});

test("request promise chains and handler-local helper chains remain inconclusive", () => {
  const chained = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      return <button onClick={() => fetch("/api/events").then(() => {})}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(chained.requests, []);
  assert.equal(chained.complete, false);
  assert.ok(chained.ambiguities.some((item) => item.code === "UNSUPPORTED_REQUEST_HELPER_CHAIN"));

  const localHelper = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      function handleClick() {
        function loadEvents() { return fetch("/api/events"); }
        loadEvents();
      }
      return <button onClick={handleClick}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(localHelper.requests, []);
  assert.equal(localHelper.complete, false);
  assert.ok(localHelper.ambiguities.some((item) => item.code === "UNSUPPORTED_REQUEST_HELPER_CHAIN"));
});

test("aliased and member-invoked request-bearing local helpers remain inconclusive", () => {
  const aliasedHelper = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      function handleClick() {
        function load() { return fetch("/api/events"); }
        const invoke = load;
        invoke();
      }
      return <button onClick={handleClick}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(aliasedHelper.requests, []);
  assert.equal(aliasedHelper.complete, false);
  assert.ok(aliasedHelper.ambiguities.some((item) => item.code === "UNSUPPORTED_REQUEST_HELPER_CHAIN"));

  const memberInvocation = collectFrontendRequestFacts(frontendProject(`
    export default function App() {
      function handleClick() {
        function load() { return fetch("/api/events"); }
        load.call(null);
      }
      return <button onClick={handleClick}>Load</button>;
    }
  `), "frontend/src/main.jsx");
  assert.deepEqual(memberInvocation.requests, []);
  assert.equal(memberInvocation.complete, false);
  assert.ok(memberInvocation.ambiguities.some((item) => item.code === "UNSUPPORTED_REQUEST_HELPER_CHAIN"));
});

test("shadowed fetch and Axios bindings are not reported as proven requests", () => {
  const fetchEvidence = collectFrontendRequestFacts(frontendProject(`
    export default function App(){ const fetch = customFetch; return <button onClick={() => fetch("/api/events")}>Load</button>; }
  `), "frontend/src/main.jsx");
  assert.equal(fetchEvidence.requests.length, 0);
  assert.ok(fetchEvidence.ambiguities.some((item) => item.code === "UNRESOLVED_FETCH_BINDING"));

  const axiosEvidence = collectFrontendRequestFacts(frontendProject(`
    import axios from "axios";
    export default function App(){ const axios = customClient; return <button onClick={() => axios.get("/api/events")}>Load</button>; }
  `), "frontend/src/main.jsx");
  assert.equal(axiosEvidence.requests.length, 0);
  assert.ok(axiosEvidence.ambiguities.some((item) => item.code === "UNRESOLVED_AXIOS_BINDING"));
});

test("global fetch reassignment prevents native fetch request evidence", () => {
  for (const globalObject of ["window", "globalThis"]) {
    const evidence = collectFrontendRequestFacts(frontendProject(`
      ${globalObject}.fetch = customFetch;
      export default function App(){ return <button onClick={() => fetch("/api/events")}>Load</button>; }
    `), "frontend/src/main.jsx");
    assert.deepEqual(evidence.requests, []);
    assert.ok(evidence.ambiguities.some((item) => item.code === "UNRESOLVED_FETCH_BINDING"));
  }
});

test("unsupported Axios methods are inconclusive and unrelated object methods are ignored", () => {
  const axiosEvidence = collectFrontendRequestFacts(frontendProject(`
    import axios from "axios";
    export default function App(){ return <main>
      <button onClick={() => axios.create("/api/events")}>Create</button>
      <button onClick={() => axios.request("/api/events")}>Request</button>
    </main>; }
  `), "frontend/src/main.jsx");
  assert.deepEqual(axiosEvidence.requests, []);
  assert.ok(axiosEvidence.ambiguities.some((item) => item.code === "UNSUPPORTED_REQUEST_CLIENT"));

  const cacheEvidence = collectFrontendRequestFacts(frontendProject(`
    const cache = { get() { return "cached"; } };
    export default function App(){ return <button onClick={() => cache.get("value")}>Load</button>; }
  `), "frontend/src/main.jsx");
  assert.deepEqual(cacheEvidence.requests, []);
  assert.deepEqual(cacheEvidence.ambiguities, []);
  assert.equal(cacheEvidence.complete, true);
});

test("unsupported JSX composition does not invent request evidence", () => {
  const evidence = collectFrontendRequestFacts(frontendProject(`
    import Events from "./Events.jsx";
    export default function App(){ return <>{enabled && <Events />}</>; }
  `, [{
    path: "frontend/src/Events.jsx",
    content: 'export default function Events(){return <button onClick={() => fetch("/api/events")}>Load</button>}',
  }]), "frontend/src/main.jsx");

  assert.equal(evidence.complete, false);
  assert.deepEqual(evidence.requests, []);
  assert.ok(evidence.ambiguities.some((item) => item.code === "UNSUPPORTED_JSX_EXPRESSION"));
});

test("reconciles matching GET and POST routes with backend provenance", () => {
  const results = reconcile(
    [request(), request({ method: "POST" })],
    [route(), route({ method: "POST", routeFile: "backend/src/routes/createEvent.js" })],
  );
  assert.deepEqual(results.map((item) => item.status), ["matched", "matched"]);
  assert.equal(results[0].matchedRoutes[0].routeFile, "backend/src/routes/events.js");
  assert.deepEqual(results[0].matchedRoutes[0].mountFiles, ["backend/src/app.js"]);
});

test("reports absence-safe missing routes and method mismatches", () => {
  const missing = reconcile([request()], [], true);
  assert.equal(missing[0].status, "missing");

  const mismatch = reconcile([request({ method: "POST" })], [route({ method: "GET" })], true);
  assert.equal(mismatch[0].status, "method_mismatch");
  assert.equal(mismatch[0].candidateRoutes[0].method, "GET");
});

test("matches static Express parameters, nested prefixes, and duplicate compatible routes", () => {
  assert.equal(compareRoutePath("/api/items/42", "/api/items/:id"), "match");
  const results = reconcile([request({ path: "/api/items/42" })], [
    route({ path: "/api/items/:id", routeFile: "backend/src/routes/items.js", mountFiles: ["backend/src/app.js", "backend/src/routes/api.js"] }),
    route({ path: "/api/items/:itemId", routeFile: "backend/src/routes/auditItems.js" }),
  ]);
  assert.equal(results[0].status, "matched");
  assert.equal(results[0].matchedRoutes.length, 2);
  assert.deepEqual(results[0].matchedRoutes[0].mountFiles, ["backend/src/app.js", "backend/src/routes/api.js"]);
});

test("treats trailing-slash-only differences as ambiguous", () => {
  const results = reconcile([request({ path: "/api/events/" })], [route({ path: "/api/events" })]);
  assert.equal(results[0].status, "ambiguous_path");
  const complexPath = reconcile([request({ path: "/api/items/42" })], [route({ path: "/api/items/:id+" })]);
  assert.equal(complexPath[0].status, "ambiguous_path");
});

test("case-only differences and embedded Express parameters are ambiguous", () => {
  assert.equal(compareRoutePath("/api/Events", "/api/events"), "ambiguous");
  assert.equal(compareRoutePath("/api/user-42", "/api/user-:id"), "ambiguous");

  const caseOnly = reconcile([request({ path: "/api/Events" })], [route({ path: "/api/events" })]);
  assert.equal(caseOnly[0].status, "ambiguous_path");
  const embeddedParameter = reconcile([request({ path: "/api/user-42" })], [route({ path: "/api/user-:id" })]);
  assert.equal(embeddedParameter[0].status, "ambiguous_path");

  assert.equal(compareRoutePath("/api/user-:id", "/api/user-:id"), "ambiguous");
  const exactEmbeddedParameter = reconcile(
    [request({ method: "POST", path: "/api/user-:id" })],
    [route({ method: "GET", path: "/api/user-:id" })],
  );
  assert.equal(exactEmbeddedParameter[0].status, "ambiguous_path");
});

test("backend absence uncertainty suppresses negative conclusions but not positive matches", () => {
  const missing = reconcile([request()], [], false);
  assert.equal(missing[0].status, "inconclusive_backend");

  const mismatch = reconcile([request({ method: "POST" })], [route({ method: "GET" })], false);
  assert.equal(mismatch[0].status, "inconclusive_backend");

  const matched = reconcile([request()], [route()], false);
  assert.equal(matched[0].status, "matched");
});

test("frontend uncertainty is reported without creating a missing-route result", () => {
  const results = reconcile([], [], true, [{
    code: "DYNAMIC_REQUEST_URL",
    filePath: "frontend/src/App.jsx",
    reason: "Dynamic request URL.",
  }]);
  assert.deepEqual(results.map((item) => item.status), ["inconclusive_frontend"]);
  assert.equal(results.some((item) => item.status === "missing"), false);
});

test("matching placeholder backend handlers remain inconclusive", () => {
  const files = frontendProject(
    'export default function App(){ const load = () => fetch("/api/events"); return <button onClick={load}>Load</button>; }',
    [
      {
        path: "backend/src/server.js",
        content: 'const express=require("express"); const events=require("./routes/events"); const app=express(); app.use("/api", events); module.exports=app;',
      },
      {
        path: "backend/src/routes/events.js",
        content: 'const express=require("express"); const router=express.Router(); router.get("/events", (req, res) => res.status(200).json({})); module.exports=router;',
      },
    ],
  );
  const evidence = collectFrontendBackendIntegrationEvidence({
    files,
    frontendEntrypoint: "frontend/src/main.jsx",
    backendEntrypoint: "backend/src/server.js",
  });
  assert.equal(evidence.results[0].status, "inconclusive_backend");
  assert.match(evidence.results[0].reason, /placeholder handler/i);
});

test("integrated passive collection preserves canonical paths and uses scoped enforcement", () => {
  const files = [
    ...frontendProject('export default function App(){return <button onClick={() => fetch("/api/events")}>Load</button>}'),
    {
      path: "backend/src/server.js",
      content: "const app = require('./app'); app.listen(3000);",
    },
    {
      path: "backend/src/app.js",
      content: "const express = require('express'); const events = require('./routes/events'); const app = express(); app.use('/api', events); module.exports = app;",
    },
    {
      path: "backend/src/routes/events.js",
      content: "const express = require('express'); const router = express.Router(); router.get('/events', handler); module.exports = router;",
    },
  ];
  const evidence = collectFrontendBackendIntegrationEvidence({
    files,
    frontendEntrypoint: "frontend/src/main.jsx",
    backendEntrypoint: "backend/src/server.js",
  });
  assert.equal(evidence.results[0].status, "matched");
  assert.equal(evidence.frontend.requests[0].filePath, "frontend/src/App.jsx");
  assert.equal(evidence.results[0].matchedRoutes[0].routeFile, "backend/src/routes/events.js");
  assert.deepEqual(evidence.results[0].matchedRoutes[0].mountFiles, ["backend/src/app.js"]);

  const serviceSource = fs.readFileSync(path.join(__dirname, "../src/services/projectGenerationService.js"), "utf8");
  assert.match(serviceSource, /collectFrontendBackendIntegrationEvidence/);
  assert.match(serviceSource, /appendFrontendBackendIntegrationAdvisories\(validation/);
  assert.match(serviceSource, /followUpAffectsBackendIntegration/);
  assert.match(serviceSource, /enforceBlocking: enforceBackendIntegration/);
});
