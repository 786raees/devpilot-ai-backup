const UNSPLASH_API_BASE = "https://api.unsplash.com";
const UNSPLASH_IMAGE_HOST = "images.unsplash.com";
const UNSPLASH_WEB_HOSTS = new Set(["unsplash.com", "www.unsplash.com"]);
const MAX_QUERY_LENGTH = 160;
const MAX_RESULTS = 10;
const REQUEST_TIMEOUT_MS = 8000;
const APP_ATTRIBUTION_SOURCE = "devpilot_ai";

const CATEGORY_QUERY_TERMS = Object.freeze({
  portfolio: "creative professional portfolio studio",
  creative: "creative professional portfolio studio",
  "video-editing": "cinematic video editing motion design studio",
  "motion-design": "motion design filmmaking creative studio",
  agency: "creative agency team collaboration workspace",
  corporate: "professional business team office collaboration",
  ecommerce: "product photography retail collection",
  restaurant: "restaurant food dining interior",
  food: "food photography restaurant dish",
  travel: "travel destination hospitality hotel landscape",
  hospitality: "hospitality hotel travel destination",
  saas: "technology software product workspace",
  technology: "technology software product interface",
  editorial: "editorial magazine culture story photography",
  blog: "editorial magazine story photography",
});

class UnsplashProviderError extends Error {
  constructor(message, code, status = 502, category = "provider_error") {
    super(message);
    this.name = "UnsplashProviderError";
    this.code = code;
    this.status = status;
    this.category = category;
  }
}

function isConfigured() {
  return typeof process.env.UNSPLASH_ACCESS_KEY === "string"
    && process.env.UNSPLASH_ACCESS_KEY.trim().length > 0;
}

function boundedText(value, maximum) {
  if (typeof value !== "string") return "";
  const normalized = value.trim().replace(/[\u0000-\u001f\u007f]/g, "");
  return normalized.slice(0, maximum);
}

function normalizeCategory(value) {
  const normalized = boundedText(value, 40).toLowerCase().replace(/[_\s]+/g, "-");
  return CATEGORY_QUERY_TERMS[normalized] ? normalized : "";
}

function normalizeOrientation(value) {
  const normalized = boundedText(value, 20).toLowerCase();
  return ["landscape", "portrait", "squarish"].includes(normalized) ? normalized : "landscape";
}

function normalizePerPage(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return 6;
  return Math.min(MAX_RESULTS, Math.max(1, parsed));
}

function buildSearchQuery({ query = "", category = "", section = "" } = {}) {
  const parts = [];
  const categoryKey = normalizeCategory(category);
  if (categoryKey) parts.push(CATEGORY_QUERY_TERMS[categoryKey]);
  const sectionText = boundedText(section, 60);
  if (sectionText) parts.push(sectionText);
  const queryText = boundedText(query, MAX_QUERY_LENGTH);
  if (queryText) parts.push(queryText);
  return [...new Set(parts)].join(" ").slice(0, MAX_QUERY_LENGTH) || "website content photography";
}

function parseHttpsUrl(value, allowedHosts) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || !allowedHosts.has(parsed.hostname.toLowerCase())) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function addAttributionParams(value) {
  const url = parseHttpsUrl(value, UNSPLASH_WEB_HOSTS);
  if (!url) return "";
  const parsed = new URL(url);
  parsed.searchParams.set("utm_source", APP_ATTRIBUTION_SOURCE);
  parsed.searchParams.set("utm_medium", "referral");
  return parsed.toString();
}

function isTrustedUnsplashImageUrl(value) {
  return Boolean(parseHttpsUrl(value, new Set([UNSPLASH_IMAGE_HOST])));
}

function isTrustedUnsplashPageUrl(value) {
  return Boolean(parseHttpsUrl(value, UNSPLASH_WEB_HOSTS));
}

function responseError(status) {
  if (status === 401 || status === 403) return new UnsplashProviderError("The image source is not configured for this server.", "UNSPLASH_AUTH_FAILED", 503, "provider_authentication");
  if (status === 404) return new UnsplashProviderError("The requested image was not found.", "UNSPLASH_NOT_FOUND", 404, "not_found");
  if (status === 429) return new UnsplashProviderError("The image source rate limit was reached.", "UNSPLASH_RATE_LIMITED", 429, "rate_limited");
  return new UnsplashProviderError("The image source is temporarily unavailable.", "UNSPLASH_PROVIDER_ERROR", 502, "provider_error");
}

async function requestJson(url, { method = "GET" } = {}) {
  if (!isConfigured()) throw new UnsplashProviderError("External image sourcing is not configured.", "UNSPLASH_NOT_CONFIGURED", 503, "not_configured");
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Client-ID ${process.env.UNSPLASH_ACCESS_KEY.trim()}`,
        "Accept-Version": "v1",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new UnsplashProviderError("The image source could not be reached.", "UNSPLASH_TIMEOUT", 504, "timeout");
  }
  if (!response.ok) throw responseError(response.status);
  try {
    return await response.json();
  } catch {
    throw new UnsplashProviderError("The image source returned an invalid response.", "UNSPLASH_INVALID_RESPONSE", 502, "invalid_response");
  }
}

function normalizePhoto(photo) {
  const id = boundedText(photo?.id, 120);
  const imageUrl = parseHttpsUrl(photo?.urls?.regular || photo?.urls?.full, new Set([UNSPLASH_IMAGE_HOST]));
  const pageUrl = addAttributionParams(photo?.links?.html);
  const photographerName = boundedText(photo?.user?.name, 160);
  const photographerProfileUrl = addAttributionParams(photo?.user?.links?.html);
  const downloadLocation = parseHttpsUrl(photo?.links?.download_location, new Set(["api.unsplash.com"]));
  const width = Number(photo?.width);
  const height = Number(photo?.height);
  if (!id || !imageUrl || !pageUrl || !photographerName || !photographerProfileUrl || !downloadLocation
    || !Number.isInteger(width) || width < 1 || width > 100000
    || !Number.isInteger(height) || height < 1 || height > 100000) return null;
  const attributionUrl = photographerProfileUrl;
  return {
    id,
    trustedImageUrl: imageUrl,
    photoPageUrl: pageUrl,
    photographerName,
    photographerProfileUrl,
    altDescription: boundedText(photo.alt_description || photo.description, 320),
    width,
    height,
    attribution: {
      provider: "Unsplash",
      photographer: photographerName,
      text: `Photo by ${photographerName} on Unsplash`,
      url: attributionUrl,
      photoUrl: pageUrl,
    },
    downloadLocation,
  };
}

async function searchPhotos(options = {}) {
  const query = buildSearchQuery(options);
  const orientation = normalizeOrientation(options.orientation);
  const perPage = normalizePerPage(options.perPage);
  if (!isConfigured()) return { available: false, reason: "not_configured", query, orientation, results: [] };
  const params = new URLSearchParams({ query, orientation, per_page: String(perPage), page: "1", content_filter: "high" });
  const body = await requestJson(`${UNSPLASH_API_BASE}/search/photos?${params.toString()}`);
  const results = Array.isArray(body?.results)
    ? body.results.map(normalizePhoto).filter(Boolean).slice(0, perPage).map(({ downloadLocation, ...photo }) => photo)
    : [];
  return { available: true, query, orientation, results };
}

async function selectPhoto(photoId) {
  const normalizedId = boundedText(photoId, 120);
  if (!/^[A-Za-z0-9_-]+$/.test(normalizedId)) {
    throw new UnsplashProviderError("The selected image ID is invalid.", "UNSPLASH_INVALID_PHOTO_ID", 400, "invalid_request");
  }
  const photo = normalizePhoto(await requestJson(`${UNSPLASH_API_BASE}/photos/${encodeURIComponent(normalizedId)}`));
  if (!photo) throw new UnsplashProviderError("The image source returned incomplete photo metadata.", "UNSPLASH_INVALID_RESPONSE", 502, "invalid_response");
  await requestJson(photo.downloadLocation);
  const { downloadLocation, ...publicPhoto } = photo;
  return publicPhoto;
}

module.exports = {
  APP_ATTRIBUTION_SOURCE,
  CATEGORY_QUERY_TERMS,
  MAX_RESULTS,
  UnsplashProviderError,
  buildSearchQuery,
  isConfigured,
  isTrustedUnsplashImageUrl,
  isTrustedUnsplashPageUrl,
  normalizePhoto,
  normalizeOrientation,
  normalizePerPage,
  searchPhotos,
  selectPhoto,
};
