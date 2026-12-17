const mongoose = require("mongoose");

const assetSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  project: { type: mongoose.Schema.Types.ObjectId, ref: "Project", default: null, index: true },
  category: { type: String, enum: ["general", "requirements", "inspiration"], required: true, index: true },
  source: { type: String, enum: ["cloudinary", "unsplash"], default: "cloudinary", index: true },
  providerAssetId: { type: String, trim: true, maxlength: 160, default: "" },
  originalFilename: { type: String, required: true, trim: true, maxlength: 255 },
  publicId: { type: String, required: true, unique: true },
  resourceType: { type: String, enum: ["image", "raw"], required: true },
  format: { type: String, required: true, lowercase: true },
  mimeType: { type: String, required: true },
  size: { type: Number, required: true, min: 1, max: 4 * 1024 * 1024 },
  secureUrl: { type: String, required: true },
  sourcePageUrl: { type: String, trim: true, maxlength: 2000, default: "" },
  photographerName: { type: String, trim: true, maxlength: 160, default: "" },
  photographerProfileUrl: { type: String, trim: true, maxlength: 2000, default: "" },
  attributionUrl: { type: String, trim: true, maxlength: 2000, default: "" },
  attributionText: { type: String, trim: true, maxlength: 320, default: "" },
  width: { type: Number, min: 1, max: 100000, default: null },
  height: { type: Number, min: 1, max: 100000, default: null },
  downloadTrackedAt: { type: Date, default: null },
  status: { type: String, enum: ["active", "delete_pending"], default: "active", index: true },
}, { timestamps: true });

module.exports = mongoose.models.Asset || mongoose.model("Asset", assetSchema);
