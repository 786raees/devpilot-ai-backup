const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const generationService = require("../src/services/projectGenerationService");
const frontendBuildabilityService = require("../src/services/frontendBuildabilityService");
const generationRunService = require("../src/services/generationRunService");
const { buildProjectGenerationContext: buildAuthoritativeProjectGenerationContext } = require("../src/generation/context/projectGenerationContext");
const { generationPlanRequiresBackend, validateGenerationPlan } = require("../src/generation/planning/generationPlan");
const { validateProjectRequirements } = require("../src/generation/validators/projectRequirementsValidator");
const { validateGeneratedProject } = require("../src/generation/validators/generatedProjectValidator");
const { hashGeneratedFiles, runPreviewVerification } = require("../src/services/previewVerificationService");
const controllerPath = path.resolve(__dirname, "../src/controllers/projectController.js");
const projectId = "507f1f77bcf86cd799439011";
const userId = "507f1f77bcf86cd799439012";
const priorFiles = [{ path: "frontend/src/Old.jsx", language: "jsx", content: "old saved implementation" }];
let projectStore;
let failRepairWithTruncation;
let capturedContext;
let forceFrontendBuildabilityFailure = false;
let cancelAfterFrontendBuildability = false;
let useAuthoritativeCampusContext = false;
let exactManifestDelivered = null;
let lastPersistedGenerationId = "";
let capturedRunCollector;
const deterministicPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

const mockProject = {
  async findOne() {
    const document = { ...projectStore };
    document.save = async () => {
      const { save, ...persisted } = document;
      Object.assign(projectStore, persisted);
      return { ...projectStore };
    };
    return document;
  },
  async findOneAndUpdate(query, update) {
    if (query.generationRunId) {
      lastPersistedGenerationId = query.generationRunId;
      if (failRepairWithTruncation && projectStore.generationRunId !== query.generationRunId) return null;
      Object.assign(projectStore, update.$set);
      return { ...projectStore };
    }
    Object.assign(projectStore, update.$set);
    return { ...projectStore };
  },
  async updateOne(query, update) {
    if (projectStore.generationRunId === query.generationRunId) Object.assign(projectStore, update.$set);
    return { modifiedCount: 1 };
  },
};
const mockUser = {
  findById() {
    return { async select() { return { userType: "technical" }; } };
  },
};
const mockAsset = {
  find() {
    return { async select() { return []; } };
  },
};

const originalLoad = Module._load;
const isControllerModule = (parent) => parent?.filename && path.basename(parent.filename).toLowerCase() === "projectcontroller.js";
Module._load = function loadWithPipelineMocks(request, parent, isMain) {
  if (isControllerModule(parent) && request === "../models/Project") return mockProject;
  if (isControllerModule(parent) && request === "../models/User") return mockUser;
  if (isControllerModule(parent) && request === "../models/Asset") return mockAsset;
  if (isControllerModule(parent) && request === "../generation/context/projectGenerationContext") {
    return { buildProjectGenerationContext: async (project) => {
      if (useAuthoritativeCampusContext) {
        capturedContext = await buildAuthoritativeProjectGenerationContext(project, {
          userType: "technical",
          inspirationImageReader: async () => ({ bytes: deterministicPng, mimeType: "image/png" }),
        });
        return capturedContext;
      }
      // Skip Asset persists empty selection arrays; the request context must not
      // recover old uploads from process-global or stale generation state.
      assert.deepEqual(project.assetSelections, []);
      assert.deepEqual(project.requirements.assetIds, []);
      capturedContext = {
        project: { id: projectId, name: project.projectName, prompt: project.prompt },
        requirements: { ...project.requirements },
        inspirations: [{ id: "cafe", source: "devpilot", title: "Cafe" }],
        visualReferences: [],
        assetManifest: [],
        attachments: [],
      };
      return capturedContext;
    } };
  }
  if (isControllerModule(parent) && request === "../services/projectGenerationService") return generationService;
  if (isControllerModule(parent) && request === "../services/previewVerificationService") return {
    ...require("../src/services/previewVerificationService"),
    schedulePostGenerationVerification: () => ({ status: "scheduled-in-test" }),
  };
  if (isControllerModule(parent) && request === "../services/generationRunService") return {
    ...generationRunService,
    persistGenerationRunStart: async () => true,
    persistGenerationRunTerminal: async () => true,
    createGenerationRunCollector: (metadata) => {
      capturedRunCollector = generationRunService.createGenerationRunCollector(metadata);
      return capturedRunCollector;
    },
  };
  if (isControllerModule(parent) && request === "../services/frontendBuildabilityService") return {
    ...frontendBuildabilityService,
    checkFrontendBuildability: async (...args) => {
      if (forceFrontendBuildabilityFailure) throw Object.assign(new Error("offline compile failed"), { code: "FRONTEND_BUILD_CHECK_FAILED" });
      const result = await frontendBuildabilityService.checkFrontendBuildability(...args);
      if (cancelAfterFrontendBuildability) projectStore.generationCancellationRequested = true;
      return result;
    },
  };
  return originalLoad.call(this, request, parent, isMain);
};
const { generateProjectForUser, getProject, updateProject } = require(controllerPath);
Module._load = originalLoad;

const sourceByPath = {
  "frontend/package.json": '{"name":"cafe","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"}}',
  "frontend/index.html": '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "frontend/src/main.jsx": 'import React from "react"; import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./index.css"; createRoot(document.getElementById("root")).render(<App />);',
  "frontend/src/App.jsx": 'import Nav from "./components/Nav.jsx"; import Hero from "./components/Hero.jsx"; import Footer from "./components/Footer.jsx"; export default function App(){return <><Nav/><Hero/><Footer/></>}',
  "frontend/src/components/Nav.jsx": 'export default function Nav(){return <nav><a href="/">Cafe</a><a href="/menu">Menu</a></nav>}',
  "frontend/src/components/Hero.jsx": 'export default function Hero(){return <main><h1>Seasonal Cafe</h1><p>Fresh menu every day.</p></main>}',
  "frontend/src/components/Footer.jsx": 'export default function Footer(){return <footer>Visit us today</footer>}',
  "frontend/src/style.css": "/* imported stylesheet intentionally has no authored declarations yet */",
  "backend/package.json": '{"name":"cafe-api","version":"1.0.0","dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}',
  "backend/src/server.js": 'const app = require("./app"); app.listen(3000);',
  "backend/src/app.js": 'module.exports = require("express")();',
  "backend/src/routes.js": 'module.exports = [];',
  "README.md": "# Provider README should be omitted in this fixture",
  ".gitignore": "node_modules\n.env",
  ".env.example": "MONGO_URI=mongodb://localhost:27017/example",
};

const campusPageNames = ["Dashboard", "Events", "Resources"];
const exactCampusPageNames = ["Home", "Events", "About"];

const exactCampusPrompt = "Build Campus Events Hub, a polished university events website with Home, Events, and About pages. Use React and plain authored CSS with responsive Desktop and Mobile layouts. The Events page must include functional client-side event filtering, and navigation between all pages must work. Include a simple MERN foundation with Express and MongoDB scaffolding, but do not add authentication, payments, realtime features, or external APIs.";

function exactCampusAppSource() {
  return 'import { BrowserRouter, Routes, Route } from "react-router-dom"; import Nav from "./components/Nav.jsx"; import Footer from "./components/Footer.jsx"; import Home from "./pages/Home.jsx"; import Events from "./pages/Events.jsx"; import About from "./pages/About.jsx"; export default function App(){const showEvents=true; const showAbout=true; return <BrowserRouter><Nav/><Routes><Route path="/" element={<section>{[true].map(() => <Home key="home" />)}</section>} /><Route path="/events" element={<section>{showEvents ? <Events /> : <Events />}</section>} /><Route path="/about" element={<section>{showAbout && <About />}</section>} /></Routes><Footer/></BrowserRouter>}';
}

const exactCampusSources = {
  "frontend/package.json": '{"name":"campus-events-hub","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0","react-router-dom":"^7.0.0"}}',
  "frontend/index.html": '<!doctype html><html><head><title>Campus Events Hub</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "frontend/src/main.jsx": 'import React from "react"; import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./index.css"; createRoot(document.getElementById("root")).render(<App />);',
  "frontend/src/App.jsx": exactCampusAppSource(),
  "frontend/src/components/Nav.jsx": 'import { Link } from "react-router-dom"; export default function Nav(){return <nav aria-label="Primary navigation"><Link to="/">Home</Link><Link to="/events">Events</Link><Link to="/about">About</Link></nav>}',
  "frontend/src/components/Footer.jsx": 'export default function Footer(){return <footer>Campus Events Hub</footer>}',
  "frontend/src/pages/Home.jsx": 'export default function Home(){return <main><h1>Campus Events Hub</h1><p>Discover upcoming university events and campus life.</p><a href="/events">Explore events</a></main>}',
  "frontend/src/pages/Events.jsx": 'import { useMemo, useState } from "react"; const events=[{title:"Research Expo",category:"Academic"},{title:"Welcome Fair",category:"Community"}]; export default function Events(){const [filter,setFilter]=useState(""); const visibleEvents=useMemo(()=>events.filter((event)=>`${event.title} ${event.category}`.toLowerCase().includes(filter.toLowerCase())),[filter]); return <main><h1>Events</h1><label htmlFor="event-filter">Filter events</label><input id="event-filter" type="search" value={filter} onChange={(event)=>setFilter(event.target.value)} />{visibleEvents.length ? <ul>{visibleEvents.map((event)=><li key={event.title}>University event details</li>)}</ul> : <p>No events match this filter.</p>}</main>}',
  "frontend/src/pages/About.jsx": 'export default function About(){return <main><h1>About Campus Events Hub</h1><p>A simple place for students to find university events.</p></main>}',
  "frontend/src/index.css": 'body{margin:0;font-family:system-ui,sans-serif;color:#172033}nav{display:flex;gap:1rem;padding:1rem;background:#e8eefb}nav a{color:#173f8a;text-decoration:none}main{max-width:72rem;margin:auto;padding:2rem}input{display:block;margin:.5rem 0 1rem;padding:.6rem}footer{padding:1rem}@media(max-width:600px){nav{flex-wrap:wrap}main{padding:1rem}}',
  "backend/package.json": '{"name":"campus-events-hub-api","version":"1.0.0","dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}',
  "backend/src/server.js": 'const app = require("./app"); app.listen(process.env.PORT || 3000);',
  "backend/src/app.js": 'const express = require("express"); const mongoose = require("mongoose"); const routes = require("./routes"); const Event = mongoose.model("Event", {}); const app = express(); app.use(express.json()); app.use("/api", routes); module.exports = app;',
  "backend/src/routes.js": 'const express = require("express"); const router = express.Router(); const events = [{ title: "Research Expo", category: "Academic" }]; router.get("/events", (request, response) => { const category = typeof request.query.category === "string" ? request.query.category : ""; const filtered = events.filter((event) => !category || event.category === category); return response.json({ events: filtered }); }); module.exports = router;',
  ".gitignore": "node_modules\n.env",
  ".env.example": "MONGO_URI=mongodb://localhost:27017/campus-events-hub\nPORT=3000",
};

const portfolioSources = {
  "frontend/package.json": '{"name":"portfolio-showcase","version":"1.0.0","type":"module","scripts":{"dev":"vite","build":"vite build","preview":"vite preview"},"dependencies":{"react":"^19.0.0","react-dom":"^19.0.0"},"devDependencies":{"vite":"^8.2.1"}}',
  "frontend/index.html": '<!doctype html><html><head><title>UI/UX Portfolio</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "frontend/src/main.jsx": 'import React from "react"; import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./index.css"; createRoot(document.getElementById("root")).render(<App />);',
  "frontend/src/App.jsx": `import Nav from "./components/Nav.jsx"; import ProjectCard from "./components/ProjectCard.jsx"; import ContactForm from "./components/ContactForm.jsx"; import Footer from "./components/Footer.jsx";
const projects=[{title:"Atlas Dashboard",description:"A clear analytics workspace for growing teams."},{title:"Mosaic Studio",description:"A visual identity and portfolio for a creative practice."},{title:"Field Notes",description:"A calm mobile experience for collecting ideas."}];
export default function App(){return <><Nav/><main><section id="hero" className="hero"><p className="eyebrow">UI/UX PORTFOLIO</p><h1>Thoughtful digital experiences, shaped with clarity.</h1><p>I design useful interfaces with a careful eye for visual detail.</p><a className="button" href="#projects">View projects</a></section><section id="about" className="section"><p className="eyebrow">ABOUT</p><h2>Design that connects people and purpose.</h2><p>I am a product designer focused on approachable, accessible web experiences.</p></section><section id="skills" className="section"><p className="eyebrow">SKILLS</p><h2>What I bring to each project</h2><ul className="skills"><li>Research and strategy</li><li>Interface design</li><li>Prototyping</li><li>Design systems</li></ul></section><section id="projects" className="section"><p className="eyebrow">PROJECTS</p><h2>Selected projects</h2><div className="project-grid"><ProjectCard title="Atlas Dashboard" description="A clear analytics workspace for growing teams."/><ProjectCard title="Mosaic Studio" description="A visual identity and portfolio for a creative practice."/><ProjectCard title="Field Notes" description="A calm mobile experience for collecting ideas."/></div></section><section id="contact" className="section"><p className="eyebrow">CONTACT</p><h2>Let's make something useful.</h2><ContactForm/></section></main><Footer/></>}`,
  "frontend/src/components/Nav.jsx": `import { useState } from "react"; export default function Nav(){const [open,setOpen]=useState(false);return <header className="site-header"><a className="brand" href="#hero">SJ Studio</a><button className="menu-button" type="button" aria-label="Toggle navigation" aria-expanded={open} onClick={()=>setOpen(!open)}>Menu</button><nav aria-label="Primary navigation" className={open?"nav-links open":"nav-links"}><a href="#about" onClick={()=>setOpen(false)}>About</a><a href="#skills" onClick={()=>setOpen(false)}>Skills</a><a href="#projects" onClick={()=>setOpen(false)}>Projects</a><a href="#contact" onClick={()=>setOpen(false)}>Contact</a><a href=\"#footer\" onClick={()=>setOpen(false)}>Footer</a></nav></header>}`,
  "frontend/src/components/ProjectCard.jsx": 'export default function ProjectCard({title,description}){return <article className="project-card"><h3>{title}</h3><p>{description}</p><a href="#contact">Discuss a project</a></article>}',
  "frontend/src/components/ContactForm.jsx": `import { useState } from \"react\"; export default function ContactForm(){const [sent,setSent]=useState(false);async function handleSubmit(event){event.preventDefault();const data=new FormData(event.currentTarget);const response=await fetch(\"/api/contact\",{method:\"POST\",headers:{\"Content-Type\":\"application/json\"},body:JSON.stringify({name:data.get(\"name\"),email:data.get(\"email\"),message:data.get(\"message\")})});setSent(response.ok)}return <form onSubmit={handleSubmit}><label htmlFor=\"contact-name\">Name</label><input id=\"contact-name\" name=\"name\" required/><label htmlFor=\"contact-email\">Email</label><input id=\"contact-email\" name=\"email\" type=\"email\" required/><label htmlFor=\"contact-message\">Message</label><textarea id=\"contact-message\" name=\"message\" required/><button className=\"button\" type=\"submit\">Send message</button>{sent&&<p role=\"status\">Thanks for reaching out.</p>}</form>}`,
  "frontend/src/components/Footer.jsx": 'export default function Footer(){return <footer id=\"footer\"><p>© 2026 SJ Studio</p><a href="#hero">Back to top</a></footer>}',
  "frontend/src/index.css": `:root{font-family:system-ui,sans-serif;color:#1b2030;background:#f6f4ef}*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0}a{color:inherit}.site-header{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:1.25rem max(4vw,1rem);background:#fff}.brand{font-weight:800;text-decoration:none;font-size:1.2rem}.nav-links{display:flex;gap:1.5rem}.nav-links a{text-decoration:none}.menu-button{display:none;border:1px solid #1b2030;background:#fff;padding:.6rem 1rem;border-radius:8px}main{max-width:1150px;margin:auto}.hero{padding:6rem 2rem 5rem;background:#ece6d9}.hero h1{max-width:13ch;font-size:clamp(2.8rem,6vw,5.5rem);line-height:1.05;letter-spacing:-.05em}.hero>p:not(.eyebrow){max-width:38rem;font-size:1.2rem}.eyebrow{font-size:.8rem;font-weight:800;letter-spacing:.15em}.section{padding:5rem 2rem;border-bottom:1px solid #dedbd3}.section h2{font-size:clamp(2rem,4vw,3rem);max-width:18ch}.skills{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem;padding:0;list-style:none}.skills li,.project-card{padding:1.5rem;background:#fff;border:1px solid #ddd8cd;border-radius:14px}.project-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1rem}.project-card h3{margin-top:0}.button{display:inline-block;margin-top:1rem;border:0;border-radius:8px;padding:.9rem 1.3rem;background:#273e57;color:#fff;text-decoration:none;cursor:pointer;font:inherit}form{display:grid;gap:.6rem;max-width:36rem}input,textarea{width:100%;padding:.8rem;border:1px solid #9ba4ad;border-radius:8px;font:inherit}textarea{min-height:8rem}footer{display:flex;justify-content:space-between;gap:1rem;padding:2rem max(4vw,1rem);background:#1b2030;color:#fff}@media(max-width:600px){.site-header{flex-wrap:wrap}.menu-button{display:inline-flex}.nav-links{flex-basis:100%;flex-direction:column;gap:.8rem}.nav-links:not(.open){display:none}.hero{padding:4rem 1.2rem}.section{padding:3.5rem 1.2rem}.skills,.project-grid{grid-template-columns:1fr}footer{flex-wrap:wrap}}`,
  "backend/package.json": '{"name":"portfolio-showcase-api","version":"1.0.0","scripts":{"start":"node src/server.js"},"dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}',
  "backend/src/server.js": 'const mongoose = require(\"mongoose\"); const app = require(\"./app\"); const port = process.env.PORT || 3000; if (!process.env.MONGO_URI) throw new Error(\"MONGO_URI is required\"); mongoose.connect(process.env.MONGO_URI).catch(() => console.error(\"Database connection failed\")); app.listen(port);',
  "backend/src/app.js": 'const express = require("express"); const routes = require("./routes"); const app = express(); app.use(express.json()); app.use("/api", routes); module.exports = app;',
  "backend/src/routes.js": 'const express = require("express"); const router = express.Router(); const Contact = require("./models/Contact"); router.get("/health", (request, response) => response.json({ status: "ok" })); router.post("/contact", async (request, response) => { const { name, email, message } = request.body || {}; if (!name || !email || !message) return response.status(400).json({ message: "Missing contact fields" }); try { await Contact.create({ name, email, message }); return response.status(201).json({ ok: true }); } catch { return response.status(500).json({ message: "Unable to save message" }); } }); module.exports = router;',
  "backend/src/models/Contact.js": 'const mongoose = require("mongoose"); const schema = new mongoose.Schema({ name: { type: String, required: true }, email: { type: String, required: true }, message: { type: String, required: true } }); module.exports = mongoose.model("Contact", schema);',
  ".gitignore": "node_modules\n.env",
  ".env.example": "MONGO_URI=mongodb://localhost:27017/portfolio-showcase\nPORT=3000",
};

function portfolioManifest() {
  const value = exactCampusMernManifest();
  value.project.name = "UI/UX Portfolio";
  value.project.summary = "A one-page responsive portfolio for a UI/UX designer.";
  value.packageConfiguration.frontendDependencies = { react: "^19.0.0", "react-dom": "^19.0.0" };
  value.designProfiles[0].referenceId = "inspirations-09";
  value.designProfiles[0].palette = ["warm cream", "ink", "muted blue"];
  value.designProfiles[0].navigation = "Responsive in-page section navigation";
  value.pageOwnership = [{ path: "frontend/src/App.jsx", role: "page", pages: ["Home"] }];
  value.visualSpecification.siteIdentity = { category: "UI/UX portfolio", audience: "Prospective clients", visualDirection: "Warm editorial portfolio with clear project storytelling", designCharacter: "Confident and approachable" };
  value.visualSpecification.pages = [{ page: "Home", sections: ["hero", "about", "skills", "projects", "contact", "footer"].map((id) => ({ id, purpose: `Present ${id} information`, layout: "Responsive section", content: `Useful ${id} content`, treatment: "Editorial portfolio composition" })) }];
  const files = [
    ["frontend/package.json", "json", []], ["frontend/index.html", "html", ["frontend/src/main.jsx"]],
    ["frontend/src/main.jsx", "jsx", ["frontend/src/App.jsx", "frontend/src/index.css"]],
    ["frontend/src/App.jsx", "jsx", ["frontend/src/components/Nav.jsx", "frontend/src/components/ProjectCard.jsx", "frontend/src/components/ContactForm.jsx", "frontend/src/components/Footer.jsx"]],
    ["frontend/src/components/Nav.jsx", "jsx", []], ["frontend/src/components/ProjectCard.jsx", "jsx", []],
    ["frontend/src/components/ContactForm.jsx", "jsx", []], ["frontend/src/components/Footer.jsx", "jsx", []],
    ["frontend/src/index.css", "css", []], ["backend/package.json", "json", []],
    ["backend/src/server.js", "javascript", ["backend/src/app.js"]], ["backend/src/app.js", "javascript", ["backend/src/routes.js"]],
    ["backend/src/routes.js", "javascript", ["backend/src/models/Contact.js"]], ["backend/src/models/Contact.js", "javascript", []], [".gitignore", "text", []], [".env.example", "text", []],
  ];
  value.files = files.map(([filePath, language, dependencies]) => ({ path: filePath, language, purpose: `Generated ${filePath}`, dependencies, assetIds: [] }));
  return value;
}

function exactCampusMernManifest() {
  const value = stagedManifest();
  value.project = {
    ...value.project,
    name: "Campus Events Hub",
    summary: "A responsive university events website with a simple MERN foundation.",
    stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
    entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
  };
  value.packageConfiguration = {
    frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0", "react-router-dom": "^7.0.0" },
    backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" },
  };
  value.designProfiles = [{
    referenceId: "Agency Inspiration-1",
    purpose: "design-reference",
    placement: "ai",
    placementDetails: "",
    customPurpose: "",
    instructions: "",
    palette: ["cool blue", "slate", "white"],
    contrast: "Clear dark text on light surfaces",
    typography: "Clean sans-serif hierarchy",
    navigation: "Compact horizontal navigation",
    composition: "Structured editorial sections",
    spacing: "Balanced generous spacing",
    components: "Simple cards and outlined controls",
    imageTreatment: "Use imagery as a restrained supporting accent",
    mood: "Welcoming and professional",
    distinctiveFeatures: ["Structured navigation", "Editorial rhythm"],
  }];
  value.pageOwnership = [
    { path: "frontend/src/App.jsx", role: "shared", pages: exactCampusPageNames },
    { path: "frontend/src/pages/Home.jsx", role: "page", pages: ["Home"] },
    { path: "frontend/src/pages/Events.jsx", role: "page", pages: ["Events"] },
    { path: "frontend/src/pages/About.jsx", role: "page", pages: ["About"] },
  ];
  value.visualSpecification.siteIdentity = {
    category: "University events platform",
    audience: "University students",
    visualDirection: "Welcoming institutional layout with clear event discovery hierarchy",
    designCharacter: "Polished, approachable, and organized",
  };
  value.visualSpecification.pages = exactCampusPageNames.map((page) => ({
    page,
    sections: [{
      id: `${page.toLowerCase()}-content`,
      purpose: `Present the ${page.toLowerCase()} destination`,
      layout: "Responsive content panel",
      content: `${page} content with clear hierarchy and useful actions`,
      treatment: "Clean institutional composition",
    }],
  }));
  value.visualSpecification.hero = { ...value.visualSpecification.hero, page: "Home" };
  const files = [
    ["frontend/package.json", "json", []],
    ["frontend/index.html", "html", ["frontend/src/main.jsx"]],
    ["frontend/src/main.jsx", "jsx", ["frontend/src/App.jsx", "frontend/src/index.css"]],
    ["frontend/src/App.jsx", "jsx", ["frontend/src/components/Nav.jsx", "frontend/src/components/Footer.jsx", "frontend/src/pages/Home.jsx", "frontend/src/pages/Events.jsx", "frontend/src/pages/About.jsx"]],
    ["frontend/src/components/Nav.jsx", "jsx", []],
    ["frontend/src/components/Footer.jsx", "jsx", []],
    ["frontend/src/pages/Home.jsx", "jsx", []],
    ["frontend/src/pages/Events.jsx", "jsx", []],
    ["frontend/src/pages/About.jsx", "jsx", []],
    ["frontend/src/index.css", "css", []],
    ["backend/package.json", "json", []],
    ["backend/src/server.js", "javascript", ["backend/src/app.js"]],
    ["backend/src/app.js", "javascript", ["backend/src/routes.js"]],
    ["backend/src/routes.js", "javascript", []],
    [".gitignore", "text", []],
    [".env.example", "text", []],
  ];
  value.files = files.map(([filePath, language, dependencies]) => ({
    path: filePath,
    language,
    purpose: `Generated ${filePath}`,
    dependencies,
    assetIds: [],
  }));
  return value;
}

function campusAppSource(mode) {
  const imports = 'import { BrowserRouter, Routes, Route } from "react-router-dom"; import Nav from "./components/Nav.jsx"; import Footer from "./components/Footer.jsx"; import Dashboard from "./pages/Dashboard.jsx"; import Events from "./pages/Events.jsx"; import Resources from "./pages/Resources.jsx";';
  if (mode === "campus-dynamic") {
    return `${imports} const pages = [{ path: "/", element: <Dashboard /> }, { path: "/events", element: <Events /> }, { path: "/resources", element: <Resources /> }]; export default function App(){return <BrowserRouter><Nav/><Routes>{pages.map((page)=><Route key={page.path} path={page.path} element={page.element}/>)}</Routes><Footer/></BrowserRouter>}`;
  }
  if (mode === "campus-unused-route") {
    return `${imports} export default function App(){const unused=<Routes><Route path="/resources" element={<Resources />} /></Routes>; return <BrowserRouter><Nav/><Routes><Route path="/" element={<Dashboard />} /><Route path='/events' element={<Events />} /></Routes><Footer/></BrowserRouter>}`;
  }
  const resourcesRoute = mode === "campus-complete"
    ? '<Route path={"/resources"} element={<Resources />} />'
    : mode === "campus-no-element" ? '<Route path={"/resources"} />' : "";
  return `${imports} export default function App(){return <BrowserRouter><Nav/><Routes><Route path="/" element={<Dashboard />} /><Route path='/events' element={<Events />} />${resourcesRoute}</Routes><Footer/></BrowserRouter>}`;
}

function campusSource(filePath, mode) {
  if (mode === "campus-mern-exact") return exactCampusSources[filePath];
  const sources = {
    "frontend/package.json": '{"name":"campus-connect","version":"1.0.0","dependencies":{"react":"^19.0.0","react-dom":"^19.0.0","react-router-dom":"^7.0.0"}}',
    "frontend/index.html": '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
    "frontend/src/main.jsx": 'import React from "react"; import { createRoot } from "react-dom/client"; import App from "./App.jsx"; import "./index.css"; createRoot(document.getElementById("root")).render(<App />);',
    "frontend/src/App.jsx": campusAppSource(mode),
    "frontend/src/components/Nav.jsx": mode === "campus-missing"
      ? 'import { Link } from "react-router-dom"; export default function Nav(){return <nav><Link to="/">Dashboard</Link><Link to="/events">Events</Link></nav>}'
      : 'import { Link } from "react-router-dom"; export default function Nav(){return <nav><Link to="/">Dashboard</Link><Link to="/events">Events</Link><Link to="/resources">Resources</Link></nav>}',
    "frontend/src/components/Footer.jsx": 'export default function Footer(){return <footer>CampusConnect student services</footer>}',
    "frontend/src/pages/Dashboard.jsx": 'export default function Dashboard(){return <main><h1>Campus dashboard</h1><p>Upcoming activity and campus announcements.</p></main>}',
    "frontend/src/pages/Events.jsx": 'export default function Events(){return <main><h1>Campus events</h1><p>Browse and join upcoming student events.</p></main>}',
    "frontend/src/pages/Resources.jsx": 'export default function Resources(){return <main><h1>Campus resources</h1><p>Find academic and student support resources.</p></main>}',
    "frontend/src/index.css": 'body{margin:0;font-family:system-ui,sans-serif;color:#172033} nav{display:flex;gap:1rem;padding:1rem;background:#eef3ff} nav a{color:#173f8a;text-decoration:none} main{max-width:72rem;margin:auto;padding:2rem} footer{padding:1rem} @media(max-width:600px){nav{flex-wrap:wrap}main{padding:1rem}}',
    "backend/package.json": '{"name":"campus-connect-api","version":"1.0.0","dependencies":{"express":"^5.0.0","mongoose":"^8.0.0"}}',
    "backend/src/server.js": 'const app = require("./app"); app.listen(3000);',
    "backend/src/app.js": 'module.exports = require("express")();',
    "backend/src/routes.js": 'module.exports = [];',
    ".gitignore": "node_modules\n.env",
    ".env.example": "MONGO_URI=mongodb://localhost:27017/campus-connect",
  };
  return sources[filePath];
}

function stagedManifest({ omitReadme = true } = {}) {
  const descriptions = [
    ["frontend/package.json", "json", []],
    ["frontend/index.html", "html", ["frontend/src/main.jsx"]],
    ["frontend/src/main.jsx", "jsx", ["frontend/src/App.jsx"]],
    ["frontend/src/App.jsx", "jsx", ["frontend/src/components/Nav.jsx", "frontend/src/components/Hero.jsx", "frontend/src/components/Footer.jsx"]],
    ["frontend/src/components/Nav.jsx", "jsx", []],
    ["frontend/src/components/Hero.jsx", "jsx", []],
    ["frontend/src/components/Footer.jsx", "jsx", []],
    ["frontend/src/style.css", "css", []],
    ["backend/package.json", "json", []],
    ["backend/src/server.js", "javascript", ["backend/src/app.js"]],
    ["backend/src/app.js", "javascript", ["backend/src/routes.js"]],
    ["backend/src/routes.js", "javascript", []],
    [".gitignore", "text", []],
    [".env.example", "text", []],
  ];
  if (!omitReadme) descriptions.push(["README.md", "markdown", []]);
  return {
    schemaVersion: 1,
    project: {
      name: "Seasonal Cafe",
      summary: "A cafe website with a responsive menu and navigation.",
      stack: ["React", "Vite", "Node.js", "Express", "MongoDB"],
      entrypoints: { frontend: "frontend/src/main.jsx", backend: "backend/src/server.js" },
    },
    packageConfiguration: {
      frontendDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
      backendDependencies: { express: "^5.0.0", mongoose: "^8.0.0" },
    },
    designProfiles: [],
    sharedContracts: "App exports default; entrypoint mounts App; backend exports the Express app.",
    pageOwnership: [{ path: "frontend/src/App.jsx", role: "page", pages: ["Home"] }],
    visualSpecification: {
      version: 1,
      siteIdentity: {
        category: "Cafe website",
        audience: "Local cafe visitors",
        visualDirection: "Warm editorial composition with clear menu-focused hierarchy",
        designCharacter: "Welcoming and practical",
      },
      designSystem: {
        colors: { primary: "espresso brown", secondary: "cream", background: "warm white", surface: "soft cream" },
        typography: "Friendly display headings with readable body text",
        spacing: "Comfortable section rhythm and compact related content",
        layout: "Constrained reading width with flexible sections",
        componentPatterns: ["Simple navigation", "Editorial content sections"],
        visualMotifs: ["Warm surfaces", "Fine divider rules"],
      },
      sharedShell: {
        headerOwner: "frontend/src/App.jsx",
        footerOwner: "frontend/src/App.jsx",
        navigation: "One shared responsive navigation owned by the application shell",
        layoutConventions: "Pages render ordered content sections inside the shared shell",
      },
      responsive: {
        navigation: "Collapse to one accessible menu on narrow screens",
        hero: "Stack the lead content vertically on mobile",
        multiColumn: "Reduce columns to one column below tablet width",
        imagery: "Keep media fluid and preserve its focal point",
        mobileComposition: "Preserve content order and CTA priority while reducing spacing",
      },
      pages: [{ page: "Home", sections: [
        { id: "hero", purpose: "Welcome visitors and establish the cafe", layout: "Typography-led hero", content: "Headline, welcome copy, and primary menu action", treatment: "Warm high-contrast lead section" },
        { id: "details", purpose: "Explain the cafe offering", layout: "Narrow editorial content section", content: "Menu and visit information", treatment: "Alternating warm surface" },
      ] }],
      hero: {
        page: "Home",
        layout: "Typography-led hero",
        hierarchy: "Display heading, supporting copy, then primary menu action",
        cta: "Primary menu action",
        visualTreatment: "Confident type-led treatment without required photography",
        mediaType: "typography-led",
        worksWithoutPhotography: true,
      },
      media: [],
      motion: {
        hover: "Subtle link emphasis",
        focus: "Visible high-contrast focus rings",
        transitions: "Short opacity transitions",
        entrance: "Restrained optional section reveal",
        scroll: "No essential scroll-bound interaction",
        navigation: "Clear menu open and close states",
        interactions: "Immediate button and link feedback",
        reducedMotion: "Disable non-essential transitions",
      },
    },
    files: descriptions.map(([filePath, language, dependencies]) => ({
      path: filePath,
      language,
      purpose: filePath === "README.md" ? "Project overview" : `Generated ${filePath}`,
      dependencies,
      assetIds: [],
    })),
  };
}

function stagedManifestWithMissingIdentity() {
  const value = stagedManifest({ omitReadme: false });
  value.layoutIslands = {
    version: 1,
    islands: [{
      containerId: "hero-section",
      sourceFile: "frontend/src/Hero.jsx",
      classification: "static-content",
      elements: [{ id: "hero-copy", tag: "p" }],
    }],
  };
  return value;
}

function campusConnectManifest() {
  const value = stagedManifest();
  value.project = {
    ...value.project,
    name: "CampusConnect",
    summary: "A campus events and resources platform.",
  };
  value.packageConfiguration.frontendDependencies["react-router-dom"] = "^7.0.0";
  value.pageOwnership = [
    { path: "frontend/src/App.jsx", role: "shared", pages: campusPageNames },
    { path: "frontend/src/pages/Dashboard.jsx", role: "page", pages: ["Dashboard"] },
    { path: "frontend/src/pages/Events.jsx", role: "page", pages: ["Events"] },
    { path: "frontend/src/pages/Resources.jsx", role: "page", pages: ["Resources"] },
  ];
  value.visualSpecification.siteIdentity = {
    category: "Campus services platform",
    audience: "Students and campus staff",
    visualDirection: "Clear institutional navigation with approachable student-focused content",
    designCharacter: "Organized and welcoming",
  };
  value.visualSpecification.sharedShell = {
    ...value.visualSpecification.sharedShell,
    headerOwner: "frontend/src/App.jsx",
    footerOwner: "frontend/src/App.jsx",
  };
  value.visualSpecification.pages = campusPageNames.map((page) => ({
    page,
    sections: [{
      id: `${page.toLowerCase()}-content`,
      purpose: `Present the ${page.toLowerCase()} destination`,
      layout: "Responsive content panel",
      content: `${page} heading and relevant campus information`,
      treatment: "Clear institutional content hierarchy",
    }],
  }));
  value.visualSpecification.hero = {
    ...value.visualSpecification.hero,
    page: "Dashboard",
  };
  const descriptions = [
    ["frontend/package.json", "json", []],
    ["frontend/index.html", "html", ["frontend/src/main.jsx"]],
    ["frontend/src/main.jsx", "jsx", ["frontend/src/App.jsx", "frontend/src/index.css"]],
    ["frontend/src/App.jsx", "jsx", ["frontend/src/components/Nav.jsx", "frontend/src/components/Footer.jsx", "frontend/src/pages/Dashboard.jsx", "frontend/src/pages/Events.jsx", "frontend/src/pages/Resources.jsx"]],
    ["frontend/src/components/Nav.jsx", "jsx", []],
    ["frontend/src/components/Footer.jsx", "jsx", []],
    ["frontend/src/pages/Dashboard.jsx", "jsx", []],
    ["frontend/src/pages/Events.jsx", "jsx", []],
    ["frontend/src/pages/Resources.jsx", "jsx", []],
    ["frontend/src/index.css", "css", []],
    ["backend/package.json", "json", []],
    ["backend/src/server.js", "javascript", ["backend/src/app.js"]],
    ["backend/src/app.js", "javascript", ["backend/src/routes.js"]],
    ["backend/src/routes.js", "javascript", []],
    [".gitignore", "text", []],
    [".env.example", "text", []],
  ];
  value.files = descriptions.map(([filePath, language, dependencies]) => ({
    path: filePath,
    language,
    purpose: `Generated ${filePath}`,
    dependencies,
    assetIds: [],
  }));
  return value;
}

function jsonResponse(value, finishReason = "stop") {
  return { ok: true, json: async () => ({ choices: [{ finish_reason: finishReason, message: { content: JSON.stringify(value) } }] }) };
}

function limitedResponse() {
  return jsonResponse({ files: [{ path: "partial" }] }, "length");
}

function requestedFiles(body) {
  const texts = body.messages.flatMap((message) => {
    if (typeof message.content === "string") return [message.content];
    return Array.isArray(message.content)
      ? message.content.filter((part) => part.type === "text").map((part) => part.text)
      : [];
  });
  const match = texts.map((text) => text.match(/these requested paths, in this order: (\[[\s\S]*?\])\. Do not include/)).find(Boolean);
  assert.ok(match, "staged request lists its exact requested files");
  return JSON.parse(match[1]);
}

function resetProject() {
  projectStore = {
    _id: projectId,
    user: userId,
    projectName: "Seasonal Cafe",
    prompt: "Build a cafe site",
    requirements: {
      projectType: "Restaurant",
      targetAudience: "Local cafe customers",
      designPreferences: ["Style: Modern", "Primary Color: Blue (#2563EB)", "Secondary Color: Slate (#334155)"],
      pages: ["Home"],
      features: ["Search"],
      devices: ["Desktop"],
      notes: "Create a polished frontend prototype with clear navigation.",
      assetIds: [],
    },
    assetSelections: [],
    assetsSkipped: true,
    noAdditionalNotes: false,
    inspirations: [{ source: "devpilot", inspirationId: "cafe" }],
    generationStatus: "ready",
    generationRunId: "",
    generationStartedAt: null,
    generatedFiles: priorFiles.map((file) => ({ ...file })),
  };
  capturedContext = null;
  useAuthoritativeCampusContext = false;
  exactManifestDelivered = null;
  lastPersistedGenerationId = "";
}

function resetCampusConnectProject() {
  resetProject();
  projectStore.projectName = "CampusConnect";
  projectStore.prompt = "Build a campus events and resources platform";
  projectStore.requirements = {
    projectType: "Education",
    targetAudience: "University students",
    designPreferences: ["Style: Modern", "Primary Color: Blue (#2563EB)", "Secondary Color: Slate (#334155)"],
    pages: [...campusPageNames],
    features: ["Search"],
    devices: ["Desktop", "Mobile"],
    notes: "Frontend-only campus information prototype with client-side browsing.",
    assetIds: [],
  };
  projectStore.assetsSkipped = true;
  projectStore.noAdditionalNotes = false;
}

function resetExactCampusProject() {
  resetProject();
  projectStore.projectName = "Campus Events Hub";
  projectStore.prompt = exactCampusPrompt;
  projectStore.requirements = {
    projectType: "Education",
    targetAudience: "University students",
    designPreferences: ["Style: Modern", "Primary Color: Blue (#2563EB)", "Secondary Color: Slate (#334155)"],
    pages: [...exactCampusPageNames],
    features: ["Search"],
    devices: ["Desktop", "Mobile"],
    notes: "Simple MERN foundation with functional navigation and client-side event filtering. No authentication, payments, realtime features, or external APIs.",
    assetIds: [],
  };
  projectStore.inspirations = [{ source: "devpilot", inspirationId: "Agency Inspiration-1" }];
  projectStore.assetsSkipped = true;
  projectStore.noAdditionalNotes = false;
  useAuthoritativeCampusContext = true;
}

function resetPortfolioProject() {
  resetProject();
  projectStore.projectName = "UI/UX Portfolio";
  projectStore.prompt = "Build a one-page UI/UX Portfolio website with Home as the only page. Target Desktop and Mobile. Use the selected UI/UX Portfolio inspiration, React, plain authored CSS, shared reusable components, responsive navigation, Hero, About, Skills, Projects, Contact, and Footer sections, exactly three project cards, a contact form interface, and simple safe Express/MongoDB scaffolding. Do not add optional features or external integrations.";
  projectStore.showcaseMode = true;
  projectStore.requirements = {
    projectType: "Portfolio",
    targetAudience: "Prospective design clients",
    designPreferences: ["Style: Minimal", "Primary Color: Amber (#D97706)", "Secondary Color: Slate (#334155)"],
    pages: ["Home"],
    features: [],
    devices: ["Desktop", "Mobile"],
    notes: "One-page portfolio with responsive anchor navigation, three projects, and a contact form interface.",
    assetIds: [],
  };
  projectStore.inspirations = [{ source: "devpilot", inspirationId: "inspirations-09" }];
  projectStore.assetsSkipped = true;
  projectStore.noAdditionalNotes = false;
  useAuthoritativeCampusContext = true;
}

async function invokeController() {
  const req = { params: { id: projectId }, userId, once() {}, on() {}, off() {} };
  const res = {
    statusCode: 200,
    destroyed: false,
    writableEnded: false,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.body = body; this.writableEnded = true; return this; },
    once() {},
    off() {},
  };
  await generateProjectForUser(req, res);
  return res;
}

async function invokeProject() {
  const req = { params: { id: projectId }, userId };
  const res = {
    statusCode: 200,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.body = body; return this; },
  };
  await getProject(req, res);
  return res;
}

async function submitExactCampusRequirements() {
  const req = {
    params: { id: projectId },
    userId,
    body: {
      projectName: projectStore.projectName,
      prompt: projectStore.prompt,
      requirements: projectStore.requirements,
      inspirations: projectStore.inspirations,
      showcaseMode: projectStore.showcaseMode === true,
      assetsSkipped: true,
      noAdditionalNotes: false,
      generationStatus: "ready",
    },
  };
  const res = {
    statusCode: 200,
    status(statusCode) { this.statusCode = statusCode; return this; },
    json(body) { this.body = body; return this; },
  };
  await updateProject(req, res);
  return res;
}

async function withProvider(mode, run) {
  const old = { key: process.env.OPENAI_API_KEY, model: process.env.OPENAI_MODEL, fetch: global.fetch, info: console.info, warn: console.warn, error: console.error };
  process.env.OPENAI_API_KEY = "mock-e2e-key";
  process.env.OPENAI_MODEL = "gpt-4.1-mini";
  console.info = () => {};
  console.warn = () => {};
  console.error = () => {};
  let callCount = 0;
  let readmeRequested = false;
  const seenBodies = [];
  const diagnostics = [];
  global.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    seenBodies.push(body);
    callCount += 1;
    const system = body.messages.find((message) => message.role === "system")?.content || "";
    const messageText = body.messages.flatMap((message) => {
      if (typeof message.content === "string") return [message.content];
      return Array.isArray(message.content)
        ? message.content.filter((part) => part.type === "text").map((part) => part.text)
        : [];
    }).join("\n");
    if (callCount === 1 && !mode.startsWith("campus-") && mode !== "portfolio-exact") return limitedResponse();
    if (system.includes("Stage A manifest response only")) {
      if (mode === "portfolio-exact") {
        exactManifestDelivered = portfolioManifest();
        return jsonResponse(exactManifestDelivered);
      }
      if (mode === "campus-mern-exact") {
        exactManifestDelivered = exactCampusMernManifest();
        return jsonResponse(exactManifestDelivered);
      }
      return jsonResponse(mode.startsWith("campus-")
        ? campusConnectManifest()
        : mode === "layout-invalid" ? stagedManifestWithMissingIdentity() : stagedManifest());
    }
    if (messageText.includes("Compare the attached visual reference images")) {
      return jsonResponse({ substantialMismatch: false, originalityViolation: false, visualIssues: [], originalityIssues: [], issues: [], score: 90 });
    }
    const lastUser = body.messages.at(-1);
    if (typeof lastUser.content === "string" && lastUser.content.includes("Make only the smallest changes")) {
      if (mode === "truncated-repair") return limitedResponse();
      if (["campus-missing", "campus-link-only", "campus-no-element", "campus-dynamic", "campus-unused-route"].includes(mode)) {
        return jsonResponse({ files: [{ path: "frontend/src/App.jsx", content: `${campusAppSource(mode)}\n/* requested-page repair attempted */` }] });
      }
      return jsonResponse({ files: [{ path: "frontend/src/index.css", content: "nav{display:flex;gap:1rem} nav a{text-decoration:none;color:#222} @media(max-width:600px){nav{flex-wrap:wrap}}" }] });
    }
    const requested = requestedFiles(body);
    if (requested.some((file) => file.path === "README.md")) readmeRequested = true;
    return jsonResponse({ files: requested.filter((file) => file.path !== "README.md").map(({ path: filePath, language }) => {
      let content = mode === "portfolio-exact" ? portfolioSources[filePath] : mode.startsWith("campus-") ? campusSource(filePath, mode) : sourceByPath[filePath];
      if (filePath === "frontend/src/App.jsx" && mode === "undeclared-dependency") {
        content = 'import "lucide-react"; export default function App(){return <main><h1>Seasonal Cafe</h1></main>}';
      }
      if (filePath === "frontend/src/App.jsx" && mode === "unsupported-dependency") {
        content = 'import "unsupported-preview-package"; export default function App(){return <main><h1>Seasonal Cafe</h1></main>}';
      }
      if (filePath === "backend/src/app.js" && mode === "malformed-backend") {
        content = "module.exports = {;";
      }
      if (filePath === "frontend/src/style.css" && mode === "malformed-css") {
        content = ".card { color #fff;";
      }
      return { path: filePath, language, content };
    }) });
  };
  console.error = (...args) => diagnostics.push(args.join(" ").slice(0, 2000));
  try {
    const value = await run({ get callCount() { return callCount; }, get readmeRequested() { return readmeRequested; }, get diagnostics() { return diagnostics; }, seenBodies });
    return value;
  } finally {
    if (old.key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = old.key;
    if (old.model === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = old.model;
    global.fetch = old.fetch;
    console.info = old.info;
    console.warn = old.warn;
    console.error = old.error;
  }
}

test("large staged generation synthesizes README and repairs an unresolved CSS import, then persists only validated output", async () => {
  resetProject();
  await withProvider("success", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 200, JSON.stringify({ body: response.body, status: projectStore.generationStatus, generationError: projectStore.generationError, diagnostics: provider.diagnostics }));
    assert.equal(response.body.success, true);
    assert.equal(projectStore.generationStatus, "completed");
    assert.ok(provider.callCount > 5, "the large project was split into bounded batches");
    assert.equal(provider.readmeRequested, false, "eligible initial-generation README files are synthesized instead of requested from the provider");
    assert.ok(capturedContext);
    assert.deepEqual(capturedContext.assetManifest, [], "Skip Asset supplies no stale uploads");
    assert.ok(provider.seenBodies.every((body) => !body.messages.some((message) => Array.isArray(message.content) && message.content.some((part) => part.type === "image_url"))));
    assert.ok(provider.seenBodies.every((body) => !JSON.stringify(body).includes("old-upload.example")));
    const persisted = projectStore.generatedFiles;
    const paths = new Set(persisted.map((file) => file.path));
    assert.ok(paths.has("README.md"));
    assert.ok(paths.has("frontend/src/index.css"), "the exact imported stylesheet is repaired deterministically");
    assert.match(persisted.find((file) => file.path === "README.md").content, /Seasonal Cafe/);
    assert.match(persisted.find((file) => file.path === "README.md").content, /components\/Nav\.jsx/);
    assert.deepEqual(require("../src/generation/validators/frontendQualityValidator").validateFrontendQuality(persisted), []);
    const { validateGeneratedProject } = require("../src/generation/validators/generatedProjectValidator");
    assert.equal(validateGeneratedProject({ schemaVersion: 1, project: stagedManifest().project, files: persisted }).valid, true);
    assert.match(persisted.find((file) => file.path === "frontend/src/index.css").content, /nav\s*\{/);
    assert.notDeepEqual(persisted, priorFiles, "all output is persisted before the endpoint reports success");
  });
});

test("staged layout identity failure preserves safe diagnostics and prior project output", async () => {
  resetProject();
  await withProvider("layout-invalid", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 422, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
    assert.equal(response.body.code, "LAYOUT_IDENTITY_INVALID");
    assert.match(response.body.message, /MISSING_ELEMENT_IDENTITY/);
    assert.equal(projectStore.generationStatus, "failed");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
    const diagnosticText = provider.diagnostics.join(" ");
    assert.match(diagnosticText, /MISSING_ELEMENT_IDENTITY/);
    assert.match(diagnosticText, /frontend\/src\/Hero\.jsx/);
    assert.doesNotMatch(diagnosticText, /export default|Seasonal Cafe|private generated source/);
  });
});

test("truncated targeted repair fails safely and leaves prior saved output intact", async () => {
  resetProject();
  await withProvider("truncated-repair", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 502, JSON.stringify({ body: response.body, status: projectStore.generationStatus, generationError: projectStore.generationError, diagnostics: provider.diagnostics }));
    assert.equal(response.body.code, "QUALITY_REPAIR_PROVIDER_FAILED");
    assert.ok(response.body.requestId);
    assert.equal(projectStore.generationStatus, "failed");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
    assert.equal(provider.readmeRequested, false, "README synthesis must not add provider work before a failed targeted repair");
    assert.ok(provider.callCount > 5);
  });
});

test("blocking frontend dependency failures do not persist generated output", async () => {
  for (const mode of ["undeclared-dependency", "unsupported-dependency"]) {
    resetProject();
    await withProvider(mode, async (provider) => {
      const response = await invokeController();
      assert.equal(response.statusCode, 422, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
      assert.equal(response.body.code, "INVALID_GENERATED_PROJECT");
      assert.equal(projectStore.generationStatus, "failed");
      assert.deepEqual(projectStore.generatedFiles, priorFiles);
    });
  }
});

test("malformed backend source is rejected before persistence and preserves prior output", async () => {
  resetProject();
  await withProvider("malformed-backend", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 422, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
    assert.equal(response.body.code, "INVALID_GENERATED_PROJECT");
    assert.equal(projectStore.generationStatus, "failed");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
  });
});

test("malformed CSS is rejected before persistence and preserves prior output", async () => {
  resetProject();
  await withProvider("malformed-css", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 422, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
    assert.equal(response.body.code, "INVALID_GENERATED_PROJECT");
    assert.equal(projectStore.generationStatus, "failed");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
    assert.match(provider.diagnostics.join(" "), /CSS_SYNTAX_INVALID/);
  });
});

test("legacy initial generation accepts a CampusConnect candidate with three mounted page destinations", async () => {
  resetCampusConnectProject();
  await withProvider("campus-complete", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 200, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
    assert.equal(projectStore.generationStatus, "completed");
    const app = projectStore.generatedFiles.find((file) => file.path === "frontend/src/App.jsx");
    assert.match(app.content, /path="\/"/);
    assert.match(app.content, /path='\/events'/);
    assert.match(app.content, /path=\{"\/resources"\}/);
  });
});

test("legacy initial generation rejects a CampusConnect candidate missing a requested page destination", async () => {
  resetCampusConnectProject();
  await withProvider("campus-missing", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 422, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
    assert.equal(response.body.code, "QUALITY_REPAIR_FAILED");
    assert.equal(projectStore.generationStatus, "failed");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
    assert.match(provider.diagnostics.join(" "), /REQUESTED_PAGE_DESTINATION_MISSING/);
  });
});

test("legacy initial generation does not count a link as a mounted requested page destination", async () => {
  resetCampusConnectProject();
  await withProvider("campus-link-only", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 422, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
    assert.equal(response.body.code, "QUALITY_REPAIR_FAILED");
    assert.equal(projectStore.generationStatus, "failed");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
    assert.match(provider.diagnostics.join(" "), /REQUESTED_PAGE_DESTINATION_MISSING/);
  });
});

test("legacy initial generation rejects a requested static route without an element and preserves prior output", async () => {
  resetCampusConnectProject();
  await withProvider("campus-no-element", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 422, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
    assert.equal(response.body.code, "QUALITY_REPAIR_FAILED");
    assert.equal(projectStore.generationStatus, "failed");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
    assert.match(provider.diagnostics.join(" "), /REQUESTED_PAGE_DESTINATION_MISSING/);
    const repairRequest = provider.seenBodies
      .flatMap((body) => body.messages || [])
      .filter((message) => message.role === "user" && typeof message.content === "string")
      .map((message) => message.content)
      .find((content) => content.includes("Make only the smallest changes"));
    assert.ok(repairRequest);
    assert.match(repairRequest, /update only these paths: \["frontend\/src\/App\.jsx"\]/);
    assert.doesNotMatch(repairRequest, /frontend\/src\/pages\/Resources\.jsx/);
  });
});

test("legacy initial generation rejects dynamic route ownership as inconclusive", async () => {
  resetCampusConnectProject();
  await withProvider("campus-dynamic", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 422, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
    assert.equal(response.body.code, "QUALITY_REPAIR_FAILED");
    assert.equal(projectStore.generationStatus, "failed");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
    assert.match(provider.diagnostics.join(" "), /REQUESTED_PAGE_EVIDENCE_INCONCLUSIVE/);
  });
});

test("one-page UI/UX Portfolio requirements traverse mocked generation, validation, and guarded persistence", async () => {
  resetPortfolioProject();
  const requirementsResponse = await submitExactCampusRequirements();
  assert.equal(requirementsResponse.statusCode, 200, JSON.stringify(requirementsResponse.body));
  const requirementCheck = validateProjectRequirements(projectStore, { requireComplete: true, requireInspiration: true });
  assert.equal(requirementCheck.valid, true, JSON.stringify(requirementCheck.issues));
  try {
    await withProvider("portfolio-exact", async (provider) => {
      const response = await invokeController();
      assert.equal(response.statusCode, 200, JSON.stringify({ body: response.body, backendRequirements: capturedContext?.generationPlan?.backendRequirements, diagnostics: provider.diagnostics }));
      assert.equal(projectStore.generationStatus, "completed");
      assert.deepEqual(capturedContext.requirements.pages, ["Home"]);
      assert.deepEqual(capturedContext.requirements.features, []);
      assert.deepEqual(capturedContext.requirements.devices, ["Desktop", "Mobile"]);
      assert.equal(capturedContext.showcaseMode, true);
      assert.equal(validateGenerationPlan(capturedContext.generationPlan).valid, true);
      assert.deepEqual(capturedContext.generationPlan.pages.map((page) => page.name), ["Home"]);
      assert.deepEqual(exactManifestDelivered.pageOwnership, [{ path: "frontend/src/App.jsx", role: "page", pages: ["Home"] }]);
      assert.ok(provider.callCount > 1);
      const paths = new Set(projectStore.generatedFiles.map((file) => file.path));
      assert.deepEqual(paths, new Set(Object.keys(portfolioSources).concat("README.md")));
      const appSource = projectStore.generatedFiles.find((file) => file.path === "frontend/src/App.jsx").content;
      for (const section of ["hero", "about", "skills", "projects", "contact"]) assert.match(appSource, new RegExp(`id="${section}"`));
      assert.equal((appSource.match(/<ProjectCard /g) || []).length, 3);
      assert.equal(validateGeneratedProject({ schemaVersion: 1, project: exactManifestDelivered.project, files: projectStore.generatedFiles }).valid, true);
      const retrieved = await invokeProject();
      assert.equal(retrieved.statusCode, 200);
      assert.deepEqual(retrieved.body.project.generatedFiles, projectStore.generatedFiles);
      const generatedFilesHash = hashGeneratedFiles(projectStore.generatedFiles);
      const generationId = lastPersistedGenerationId;
      assert.match(generationId, /^[0-9a-f-]{36}$/i);
      if (process.env.DEVPILOT_E2E_PORTFOLIO_PATH) {
        const outputPath = path.resolve(process.env.DEVPILOT_E2E_PORTFOLIO_PATH);
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, JSON.stringify({ projectId, generationId, generatedFilesHash, runDiagnostics: capturedRunCollector?.snapshot({ status: "completed" }), project: retrieved.body.project }));
      }
    });
  } finally {
    useAuthoritativeCampusContext = false;
  }
});

test("exact Campus Events Hub requirements flow through the authoritative MERN pipeline, persistence, retrieval, and preview identity", async () => {
  resetExactCampusProject();
  const requirementsResponse = await submitExactCampusRequirements();
  assert.equal(requirementsResponse.statusCode, 200, JSON.stringify(requirementsResponse.body));
  const requirementCheck = validateProjectRequirements(projectStore, { requireComplete: true, requireInspiration: true });
  assert.equal(requirementCheck.valid, true, JSON.stringify(requirementCheck.issues));
  const previewDiagnostics = [];
  try {
    await withProvider("campus-mern-exact", async (provider) => {
      const response = await invokeController();
      assert.equal(response.statusCode, 200, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
      assert.equal(projectStore.generationStatus, "completed");

      assert.ok(capturedContext?.generationPlan);
      assert.equal(validateGenerationPlan(capturedContext.generationPlan).valid, true);
      assert.deepEqual(capturedContext.requirements.pages, exactCampusPageNames);
      assert.deepEqual(capturedContext.generationPlan.pages.map((page) => page.name), exactCampusPageNames);
      assert.equal(generationPlanRequiresBackend(capturedContext.generationPlan), true);
      const searchFeature = capturedContext.generationPlan.features.find((feature) => feature.name === "Search");
      assert.equal(searchFeature?.implementation?.mode, "client-side");
      assert.equal(searchFeature?.persistence?.required, false);
      assert.deepEqual(searchFeature?.backendRequirementIds, []);
      assert.equal(capturedContext.generation.target, "mern-web-application");
      assert.deepEqual(exactManifestDelivered.pageOwnership.filter((entry) => entry.role === "page").map((entry) => entry.pages[0]), exactCampusPageNames);
      assert.equal(exactManifestDelivered.project.entrypoints.backend, "backend/src/server.js");

      const persistedPaths = new Set(projectStore.generatedFiles.map((file) => file.path));
      for (const requiredPath of [
        "frontend/index.html",
        "frontend/src/main.jsx",
        "frontend/src/App.jsx",
        "frontend/src/pages/Home.jsx",
        "frontend/src/pages/Events.jsx",
        "frontend/src/pages/About.jsx",
        "frontend/src/index.css",
        "backend/package.json",
        "backend/src/server.js",
        "backend/src/app.js",
        "backend/src/routes.js",
      ]) assert.ok(persistedPaths.has(requiredPath), `persisted required file: ${requiredPath}`);

      const app = projectStore.generatedFiles.find((file) => file.path === "frontend/src/App.jsx");
      const events = projectStore.generatedFiles.find((file) => file.path === "frontend/src/pages/Events.jsx");
      assert.match(app.content, /Home\.jsx/);
      assert.match(app.content, /Events\.jsx/);
      assert.match(app.content, /About\.jsx/);
      assert.match(events.content, /type="search"/);
      assert.match(events.content, /setFilter/);
      assert.match(events.content, /onChange/);
      assert.match(events.content, /\.filter\(/);

      const retrieved = await invokeProject();
      assert.equal(retrieved.statusCode, 200);
      assert.deepEqual(retrieved.body.project.generatedFiles, projectStore.generatedFiles);

      const generatedFilesHash = hashGeneratedFiles(projectStore.generatedFiles);
      const generationId = lastPersistedGenerationId;
      assert.match(generationId, /^[0-9a-f-]{36}$/i);
      if (process.env.DEVPILOT_E2E_CANDIDATE_PATH) {
        const outputPath = path.resolve(process.env.DEVPILOT_E2E_CANDIDATE_PATH);
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, JSON.stringify({
          projectId,
          generationId,
          generatedFilesHash,
          runDiagnostics: capturedRunCollector?.snapshot({ status: "completed" }),
          project: retrieved.body.project,
        }));
      }
      const preview = await runPreviewVerification({
        projectId,
        userId,
        generationId,
        generatedFilesHash,
        projectModel: mockProject,
        verifier: async () => ({
          outcome: "passed",
          durationMs: 8,
          viewports: [
            { name: "Desktop", outcome: "passed", navigation: { status: "visible" } },
            { name: "Mobile", outcome: "passed", navigation: { status: "visible" } },
          ],
        }),
        persistDiagnostic: async (details) => previewDiagnostics.push(details),
      });
      assert.equal(preview.status, "passed", JSON.stringify({ preview, projectId, generationId, generatedFilesHash, currentHash: hashGeneratedFiles(projectStore.generatedFiles) }));
      assert.equal(previewDiagnostics.length, 1);
      assert.equal(previewDiagnostics[0].generationId, generationId);
      assert.equal(previewDiagnostics[0].event.generatedFilesHash, generatedFilesHash);
      assert.deepEqual(previewDiagnostics[0].event.verificationViewports.map((viewport) => viewport.name), ["Desktop", "Mobile"]);
    });
  } finally {
    useAuthoritativeCampusContext = false;
  }
});

test("legacy initial generation ignores an unused JSX route and preserves prior output", async () => {
  resetCampusConnectProject();
  await withProvider("campus-unused-route", async (provider) => {
    const response = await invokeController();
    assert.equal(response.statusCode, 422, JSON.stringify({ body: response.body, diagnostics: provider.diagnostics }));
    assert.equal(response.body.code, "QUALITY_REPAIR_FAILED");
    assert.equal(projectStore.generationStatus, "failed");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
    assert.match(provider.diagnostics.join(" "), /REQUESTED_PAGE_DESTINATION_MISSING/);
  });
});

test("initial frontend buildability failure blocks persistence and preserves prior output", async () => {
  resetCampusConnectProject();
  forceFrontendBuildabilityFailure = true;
  try {
    const result = await withProvider("campus-complete", () => invokeController());
    assert.equal(result.statusCode, 422);
    assert.equal(result.body.code, "FRONTEND_BUILD_CHECK_FAILED");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
  } finally {
    forceFrontendBuildabilityFailure = false;
  }
});

test("initial cancellation immediately after frontend buildability does not persist generated files", async () => {
  resetCampusConnectProject();
  cancelAfterFrontendBuildability = true;
  try {
    const result = await withProvider("campus-complete", () => invokeController());
    assert.equal(result.statusCode, 499);
    assert.equal(result.body.code, "GENERATION_CANCELLED");
    assert.deepEqual(projectStore.generatedFiles, priorFiles);
  } finally {
    cancelAfterFrontendBuildability = false;
  }
});
