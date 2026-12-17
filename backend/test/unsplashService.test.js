const assert = require("node:assert/strict");
const test = require("node:test");
const unsplash = require("../src/services/unsplashService");

const photo = {
  id: "photo-123",
  width: 1600,
  height: 1000,
  alt_description: "A chef preparing a plated dish",
  description: "Restaurant kitchen",
  urls: { regular: "https://images.unsplash.com/photo-123?ixid=abc&fm=jpg" },
  links: {
    html: "https://unsplash.com/photos/photo-123",
    download_location: "https://api.unsplash.com/photos/photo-123/download?ixid=abc",
  },
  user: {
    name: "A Photographer",
    links: { html: "https://unsplash.com/@photographer" },
  },
};

function withFetch(fetchImpl, run) {
  const previousKey = process.env.UNSPLASH_ACCESS_KEY;
  const previousFetch = global.fetch;
  process.env.UNSPLASH_ACCESS_KEY = "test-unsplash-key";
  global.fetch = fetchImpl;
  return Promise.resolve().then(run).finally(() => {
    if (previousKey === undefined) delete process.env.UNSPLASH_ACCESS_KEY;
    else process.env.UNSPLASH_ACCESS_KEY = previousKey;
    global.fetch = previousFetch;
  });
}

test("category-aware search returns bounded sanitized attribution metadata", async () => {
  let requestUrl;
  await withFetch(async (url, options) => {
    requestUrl = String(url);
    assert.equal(options.headers.Authorization, "Client-ID test-unsplash-key");
    assert.equal(options.headers["Accept-Version"], "v1");
    return { ok: true, status: 200, json: async () => ({ results: [photo, { ...photo, id: "invalid", urls: { regular: "https://evil.example/photo.jpg" } }] }) };
  }, async () => {
    const result = await unsplash.searchPhotos({ category: "restaurant", query: "bistro", section: "hero", orientation: "portrait", perPage: 50 });
    const parsed = new URL(requestUrl);
    assert.equal(parsed.pathname, "/search/photos");
    assert.match(parsed.searchParams.get("query"), /restaurant|bistro|hero/);
    assert.equal(parsed.searchParams.get("orientation"), "portrait");
    assert.equal(parsed.searchParams.get("per_page"), "10");
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].id, "photo-123");
    assert.equal(result.results[0].trustedImageUrl, photo.urls.regular);
    assert.match(result.results[0].attribution.url, /utm_source=devpilot_ai/);
    assert.match(result.results[0].attribution.photoUrl, /utm_medium=referral/);
    assert.equal("downloadLocation" in result.results[0], false);
  });
});

test("missing credentials disable optional sourcing without failing the caller", async () => {
  const previousKey = process.env.UNSPLASH_ACCESS_KEY;
  const previousFetch = global.fetch;
  delete process.env.UNSPLASH_ACCESS_KEY;
  global.fetch = async () => { throw new Error("unexpected provider call"); };
  try {
    assert.deepEqual(await unsplash.searchPhotos({ category: "portfolio" }), {
      available: false,
      reason: "not_configured",
      query: "creative professional portfolio studio",
      orientation: "landscape",
      results: [],
    });
  } finally {
    if (previousKey === undefined) delete process.env.UNSPLASH_ACCESS_KEY;
    else process.env.UNSPLASH_ACCESS_KEY = previousKey;
    global.fetch = previousFetch;
  }
});

test("selecting a photo tracks the download and returns only trusted public metadata", async () => {
  const requested = [];
  await withFetch(async (url, options) => {
    requested.push({ url: String(url), options });
    if (requested.length === 1) return { ok: true, status: 200, json: async () => photo };
    return { ok: true, status: 200, json: async () => ({}) };
  }, async () => {
    const result = await unsplash.selectPhoto("photo-123");
    assert.equal(requested.length, 2);
    assert.match(requested[0].url, /\/photos\/photo-123$/);
    assert.match(requested[1].url, /\/photos\/photo-123\/download/);
    assert.equal(result.id, "photo-123");
    assert.equal(result.photographerName, "A Photographer");
    assert.equal(result.width, 1600);
    assert.equal("downloadLocation" in result, false);
  });
});

test("authentication, rate-limit, malformed URL, and timeout failures are normalized", async () => {
  await assert.rejects(withFetch(async () => ({ ok: false, status: 401 }), () => unsplash.searchPhotos({ query: "x" })), (error) => error.code === "UNSPLASH_AUTH_FAILED" && error.status === 503);
  await assert.rejects(withFetch(async () => ({ ok: false, status: 429 }), () => unsplash.searchPhotos({ query: "x" })), (error) => error.code === "UNSPLASH_RATE_LIMITED" && error.status === 429);
  await assert.rejects(withFetch(async () => ({ ok: true, status: 200, json: async () => ({ results: [photo] }) }), () => unsplash.selectPhoto("bad.id")), (error) => error.code === "UNSPLASH_INVALID_PHOTO_ID");
  await assert.rejects(withFetch(async () => { throw new Error("network detail"); }, () => unsplash.searchPhotos({ query: "x" })), (error) => error.code === "UNSPLASH_TIMEOUT" && error.status === 504);
});

test("category and section query construction stays bounded and supports media-led categories", () => {
  assert.equal(unsplash.buildSearchQuery({ category: "video editing", section: "showreel" }), "cinematic video editing motion design studio showreel");
  assert.equal(unsplash.normalizeOrientation("unsupported"), "landscape");
  assert.equal(unsplash.normalizePerPage(0), 1);
  assert.equal(unsplash.normalizePerPage(100), 10);
});
