/**
 * Jobcityjob – Email delivery & bounce webhooks
 *
 * Mount on your backend (Express example).
 * Supports common payload shapes from Resend, SendGrid, Amazon SES (SNS),
 * and a simple generic JSON format for internal testing.
 *
 * SECURITY: all webhook routes fail closed. Provider signatures are verified
 * before any event is stored, and internal/read routes require an API key.
 * Never log or expose the values of the secrets below.
 *
 * Required env:
 *   RESEND_WEBHOOK_SECRET        – Svix/Resend signing secret (whsec_...)
 *   SENDGRID_WEBHOOK_PUBLIC_KEY  – SendGrid signed-event ECDSA public key (PEM)
 *   JOBCITYJOB_API_SECRET        – protects /events, /suppressed and generic test route
 *
 * Amazon SES/SNS messages are verified against the signed certificate URL in
 * each message (HTTPS + AWS hostname allowlist). No extra SNS secret is needed.
 *
 * The old optional SENDGRID_WEBHOOK_VERIFY shared-header mode is no longer
 * accepted because it did not authenticate the message body.
 */

import "./load-env.js"; // load project-root .env (server-side only)

import express from "express";
import crypto from "crypto";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(__dirname, "email-events.json");
const SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;
const SNS_MAX_AGE_MS = 15 * 60 * 1000;

/** Persist events to a local JSON file (swap for a database in production). */
function loadEvents() {
  try {
    if (!fs.existsSync(DATA_FILE)) return [];
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch {
    return [];
  }
}

function saveEvents(events) {
  const trimmed = events.slice(0, 5000); // cap growth
  fs.writeFileSync(DATA_FILE, JSON.stringify(trimmed, null, 2));
}

function appendEvent(evt) {
  const events = loadEvents();
  events.unshift({
    id: evt.id || crypto.randomUUID(),
    at: evt.at || new Date().toISOString(),
    ...evt,
  });
  saveEvents(events);
  return events[0];
}

/* ---------------- Signature verification helpers ---------------- */

function headerValue(headers, name) {
  const v = headers && headers[String(name).toLowerCase()];
  if (Array.isArray(v)) return String(v[0] ?? "");
  return v == null ? "" : String(v);
}

function asBuffer(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(value == null ? "" : String(value), "utf8");
}

function safeEqualBuffers(a, b) {
  if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b) || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function safeEqualText(a, b) {
  return safeEqualBuffers(Buffer.from(String(a ?? "")), Buffer.from(String(b ?? "")));
}

function parseTimestamp(value) {
  const s = String(value ?? "").trim();
  if (!s) return NaN;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return NaN;
    return s.length > 10 ? n : n * 1000; // treat 10-digit values as Unix seconds
  }
  return Date.parse(s);
}

function freshTimestamp(value, maxAgeMs, nowMs) {
  const t = parseTimestamp(value);
  return Number.isFinite(t) && Math.abs(nowMs - t) <= maxAgeMs;
}

function normalizePem(value) {
  return String(value ?? "").replace(/\\n/g, "\n").trim();
}

/**
 * Resend uses Svix signatures:
 *   svix-id, svix-timestamp, svix-signature: "v1,<base64>,..."
 * HMAC-SHA256 is computed over `${id}.${timestamp}.${rawBody}`.
 */
export function verifySvixSignature(rawBody, headers, secret, nowMs = Date.now()) {
  if (!secret) return false;
  const id = headerValue(headers, "svix-id");
  const timestamp = headerValue(headers, "svix-timestamp");
  const signatureHeader = headerValue(headers, "svix-signature");
  if (!id || !timestamp || !signatureHeader) return false;
  if (!freshTimestamp(timestamp, SIGNATURE_MAX_AGE_MS, nowMs)) return false;

  const key = String(secret).startsWith("whsec_")
    ? Buffer.from(String(secret).slice(6), "base64")
    : Buffer.from(String(secret), "utf8");
  if (!key.length) return false;

  const prefix = Buffer.from(`${id}.${timestamp}.`, "utf8");
  const signed = Buffer.concat([prefix, asBuffer(rawBody)]);
  const expected = crypto.createHmac("sha256", key).update(signed).digest();

  const candidates = signatureHeader
    .split(/\s+/)
    .filter((part) => part.startsWith("v1,"))
    .map((part) => part.slice(3))
    .filter(Boolean);

  for (const candidate of candidates) {
    let supplied;
    try {
      supplied = Buffer.from(candidate, "base64");
    } catch {
      continue;
    }
    if (safeEqualBuffers(expected, supplied)) return true;
  }
  return false;
}

/**
 * SendGrid signed events use ECDSA P-256 over `${timestamp}${rawBody}`:
 *   x-twilio-email-event-webhook-timestamp
 *   x-twilio-email-event-webhook-signature (base64)
 */
export function verifySendGridSignature(rawBody, headers, publicKey, nowMs = Date.now()) {
  const key = normalizePem(publicKey);
  const timestamp = headerValue(headers, "x-twilio-email-event-webhook-timestamp");
  const signature = headerValue(headers, "x-twilio-email-event-webhook-signature");
  if (!key || !timestamp || !signature) return false;
  if (!freshTimestamp(timestamp, SIGNATURE_MAX_AGE_MS, nowMs)) return false;

  try {
    const verifier = crypto.createVerify("SHA256");
    verifier.update(Buffer.concat([Buffer.from(timestamp, "utf8"), asBuffer(rawBody)]));
    return verifier.verify(key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

/** SNS certificates must come from HTTPS AWS SNS endpoints only. */
export function isAllowedSnsCertificateUrl(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  if (!/^sns\.[a-z0-9-]+\.amazonaws\.com$/i.test(url.hostname)) return false;
  return /^\/SimpleNotificationService-[\w-]+\.pem$/.test(url.pathname);
}

const snsCertCache = new Map();

export async function fetchSnsCertificate(url, fetchImpl = fetch) {
  if (!isAllowedSnsCertificateUrl(url)) return "";
  if (snsCertCache.has(url)) return snsCertCache.get(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) return "";
    const text = await response.text();
    if (!text.includes("BEGIN CERTIFICATE")) return "";
    snsCertCache.set(url, text);
    return text;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

/** Verify an Amazon SNS envelope using its own signed certificate (Sig v1 SHA-1 or v2 SHA-256). */
export async function verifySnsSignature(message, certificateFetcher = fetchSnsCertificate, nowMs = Date.now()) {
  if (!message || typeof message !== "object" || Array.isArray(message)) return false;
  const signatureVersion = String(message.SignatureVersion ?? "1");
  if (signatureVersion !== "1" && signatureVersion !== "2") return false;
  if (!message.Signature || !message.Message || !message.MessageId || !message.Timestamp || !message.TopicArn || !message.Type) {
    return false;
  }
  if (!isAllowedSnsCertificateUrl(message.SigningCertURL)) return false;
  if (!freshTimestamp(message.Timestamp, SNS_MAX_AGE_MS, nowMs)) return false;

  const fields = ["Message", "MessageId"];
  if (Object.prototype.hasOwnProperty.call(message, "Subject")) fields.push("Subject");
  fields.push("Timestamp", "TopicArn", "Type");
  const canonical = fields.map((field) => `${field}\n${message[field]}\n`).join("");

  const certificate = await certificateFetcher(message.SigningCertURL);
  if (!certificate) return false;
  try {
    const verifier = crypto.createVerify(signatureVersion === "2" ? "RSA-SHA256" : "RSA-SHA1");
    verifier.update(canonical, "utf8");
    return verifier.verify(certificate, Buffer.from(message.Signature, "base64"));
  } catch {
    return false;
  }
}

/** Internal routes: fail closed unless JOBCITYJOB_API_SECRET is configured. */
export function requireApiKey(req, res, next) {
  const configured = process.env.JOBCITYJOB_API_SECRET;
  const supplied = headerValue(req.headers, "x-jobcityjob-key");
  if (!configured || !safeEqualText(supplied, configured)) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }
  return next();
}

function requireResendSignature(req, res, next) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const raw = req.rawBody || asBuffer(JSON.stringify(req.body ?? {}));
  if (!secret || !verifySvixSignature(raw, req.headers, secret)) {
    return res.status(401).json({ ok: false, error: "Invalid webhook signature" });
  }
  return next();
}

function requireSendGridSignature(req, res, next) {
  const publicKey = process.env.SENDGRID_WEBHOOK_PUBLIC_KEY;
  const raw = req.rawBody || asBuffer(JSON.stringify(req.body ?? {}));
  if (!publicKey || !verifySendGridSignature(raw, req.headers, publicKey)) {
    return res.status(401).json({ ok: false, error: "Invalid webhook signature" });
  }
  return next();
}

async function requireSnsSignature(req, res, next) {
  let message = req.body;
  if (typeof message === "string") {
    try {
      message = JSON.parse(message);
    } catch {
      return res.status(401).json({ ok: false, error: "Invalid webhook signature" });
    }
  }
  if (!(await verifySnsSignature(message))) {
    return res.status(401).json({ ok: false, error: "Invalid webhook signature" });
  }
  req.snsMessage = message;
  return next();
}

/* ---------------- Payload normalization ---------------- */

/** Normalize provider-specific payloads → Jobcityjob event */
function normalizeEvent(raw, source) {
  // --- Resend (email.* events) ---
  if (source === "resend" || raw?.type?.startsWith?.("email.")) {
    const type = String(raw.type || "");
    const data = raw.data || {};
    let status = "unknown";
    if (type.includes("bounced") || type.includes("failed")) status = "bounced";
    else if (type.includes("complained")) status = "complained";
    else if (type.includes("delivered")) status = "delivered";
    else if (type.includes("opened")) status = "opened";
    else if (type.includes("clicked")) status = "clicked";
    else if (type.includes("sent") || type.includes("delivery_delayed")) status = type.split(".").pop();

    const to = Array.isArray(data.to) ? data.to[0] : data.to || data.email;
    return {
      provider: "resend",
      status,
      email: to,
      messageId: data.email_id || data.id || raw.id,
      bounceType: data.bounce?.type || data.bounce_type || null,
      reason: data.bounce?.message || data.failed?.reason || data.reason || type,
      rawType: type,
    };
  }

  // --- SendGrid event array ---
  if (source === "sendgrid" || Array.isArray(raw)) {
    const list = Array.isArray(raw) ? raw : [raw];
    return list.map((item) => {
      const ev = String(item.event || "").toLowerCase();
      let status = ev;
      if (ev === "bounce" || ev === "blocked" || ev === "dropped") status = "bounced";
      if (ev === "spamreport") status = "complained";
      return {
        provider: "sendgrid",
        status,
        email: item.email,
        messageId: item.sg_message_id || item["smtp-id"],
        bounceType: item.type || item.bounce_classification || null,
        reason: item.reason || item.response || ev,
        rawType: ev,
      };
    });
  }

  // --- Amazon SES via SNS ---
  if (source === "ses" || raw?.Type === "Notification" || raw?.notificationType) {
    let body = raw;
    if (typeof raw.Message === "string") {
      try {
        body = JSON.parse(raw.Message);
      } catch {
        body = raw;
      }
    }
    const nType = body.notificationType || body.eventType;
    const mail = body.mail || {};
    const bounce = body.bounce || {};
    const complaint = body.complaint || {};
    let status = "unknown";
    if (nType === "Bounce") status = "bounced";
    else if (nType === "Complaint") status = "complained";
    else if (nType === "Delivery") status = "delivered";

    const recipients =
      (bounce.bouncedRecipients || complaint.complainedRecipients || mail.destination || []).map(
        (r) => (typeof r === "string" ? r : r.emailAddress)
      );

    return recipients.map((email) => ({
      provider: "ses",
      status,
      email,
      messageId: mail.messageId,
      bounceType: bounce.bounceType || null,
      reason: bounce.bouncedRecipients?.[0]?.diagnosticCode || nType,
      rawType: nType,
    }));
  }

  // --- Generic Jobcityjob test payload ---
  // { "status": "bounced", "email": "a@b.com", "messageId": "...", "reason": "..." }
  if (raw?.email && raw?.status) {
    return {
      provider: raw.provider || "generic",
      status: String(raw.status).toLowerCase(),
      email: raw.email,
      messageId: raw.messageId || null,
      bounceType: raw.bounceType || null,
      reason: raw.reason || null,
      rawType: raw.status,
      candidateId: raw.candidateId || null,
      employerId: raw.employerId || null,
    };
  }

  return null;
}

function asArray(normalized) {
  if (!normalized) return [];
  return Array.isArray(normalized) ? normalized : [normalized];
}

/** Hard bounces & complaints → suppress future sends */
export function isSuppressed(email, events = loadEvents()) {
  const addr = String(email || "").toLowerCase().trim();
  return events.some(
    (e) =>
      String(e.email || "").toLowerCase() === addr &&
      (e.status === "bounced" || e.status === "complained") &&
      e.bounceType !== "Transient" // SES soft bounce
  );
}

/* ---------------- Router ---------------- */

function captureRawBody(req, res, buf) {
  req.rawBody = Buffer.from(buf);
}

const jsonBody = express.json({ type: "*/*", verify: captureRawBody });
const textBody = express.text({ type: "*/*", verify: captureRawBody });

export function createEmailWebhookRouter() {
  const router = express.Router();

  // Resend / generic JSON — Svix signature required.
  router.post("/webhooks/email/resend", jsonBody, requireResendSignature, (req, res) => {
    const events = asArray(normalizeEvent(req.body, "resend"));
    events.forEach((e) => appendEvent(e));
    res.status(200).json({ ok: true, accepted: events.length });
  });

  // SendGrid posts a JSON array — ECDSA signature required.
  router.post("/webhooks/email/sendgrid", jsonBody, requireSendGridSignature, (req, res) => {
    const events = asArray(normalizeEvent(req.body, "sendgrid"));
    events.forEach((e) => appendEvent(e));
    res.status(200).json({ ok: true, accepted: events.length });
  });

  // SES SNS (may be text/plain JSON) — SNS signature required.
  router.post("/webhooks/email/ses", textBody, async (req, res) => {
    try {
      await requireSnsSignature(req, res, () => {});
      if (res.headersSent) return;
      const message = req.snsMessage;
      if (message.Type === "SubscriptionConfirmation") {
        console.info("SES SNS subscription confirmation received and signature verified.");
        return res.status(200).json({ ok: true, confirmation: "confirm-subscription-manually" });
      }
      const events = asArray(normalizeEvent(message, "ses"));
      events.forEach((e) => appendEvent(e));
      return res.status(200).json({ ok: true, accepted: events.length });
    } catch (error) {
      console.error("[jobcityjob] SES webhook processing failed:", error && error.name ? error.name : "unknown error");
      return res.status(500).json({ ok: false, error: "Webhook processing failed" });
    }
  });

  // Internal test + multi-provider endpoint — API key required.
  router.post("/webhooks/email", jsonBody, requireApiKey, (req, res) => {
    const events = asArray(normalizeEvent(req.body, req.body?.provider || "generic"));
    if (!events.length) {
      return res.status(400).json({ ok: false, error: "Unrecognized payload" });
    }
    const saved = events.map((e) => appendEvent(e));
    return res.status(200).json({ ok: true, events: saved });
  });

  // List recent events — API key required (fails closed when unconfigured).
  router.get("/webhooks/email/events", requireApiKey, (req, res) => {
    const status = req.query.status;
    let events = loadEvents();
    if (status) events = events.filter((e) => e.status === status);
    return res.json({ ok: true, events: events.slice(0, 200) });
  });

  // Suppression check before send — API key required.
  router.get("/webhooks/email/suppressed", requireApiKey, (req, res) => {
    const email = req.query.email;
    if (!email) return res.status(400).json({ ok: false, error: "email required" });
    return res.json({ ok: true, email, suppressed: isSuppressed(email) });
  });

  return router;
}

/** Guard to call before sendInterviewEmail */
export function assertNotSuppressed(email) {
  if (isSuppressed(email)) {
    const err = new Error("Recipient is suppressed due to bounce or complaint");
    err.code = "EMAIL_SUPPRESSED";
    throw err;
  }
}

// Standalone run: node server/email-webhooks.js
if (process.argv[1] && process.argv[1].includes("email-webhooks")) {
  const app = express();
  app.use(createEmailWebhookRouter());

  // Local preview: also serve the built SPA (public/) so client-side routes
  // like /desk load index.html — mirrors the Vercel/Netlify rewrites.
  // Webhook routes above keep priority. Run `node scripts/build.js` first.
  const PUBLIC_DIR = path.join(__dirname, "..", "public");
  app.use(express.static(PUBLIC_DIR));
  app.use((req, res, next) => {
    if (req.path.startsWith("/webhooks/")) return next();
    return res.sendFile(path.join(PUBLIC_DIR, "index.html"));
  });

  // Listens on all interfaces (0.0.0.0) so it works both locally and over
  // the LAN/internet — same port as the deployed site: 5500.
  const port = Number(process.env.PORT || 5500);

  // Pre-flight: another process (e.g. VS Code Live Server) may already own
  // this port. Node reuses the port silently, so requests would alternate
  // between us and that server — and /desk 404s whenever the other one
  // answers. Warn early instead of failing confusingly.
  const probe = net.createConnection({ host: "127.0.0.1", port });
  probe.once("connect", () => {
    console.warn(`[!] Port ${port} is already in use — usually VS Code Live Server.`);
    console.warn(`    Stop that server (VS Code status bar → "Stop Live Server") `);
    console.warn(`    and restart this preview, otherwise /desk will randomly give`);
    console.warn(`    "Cannot GET /desk" when the other server answers the request.`);
    probe.end();
  });
  probe.once("error", () => {});

  app.listen(port, () => {
    const lan = Object.values(os.networkInterfaces())
      .flat()
      .find((i) => i.family === "IPv4" && !i.internal)?.address;
    console.log(`Jobcityjob webhooks + site preview listening on 0.0.0.0:${port}`);
    console.log(`  local:  http://localhost:${port}/  (use /desk for admin)`);
    if (lan) console.log(`  online: http://${lan}:${port}/  (open via your machine's IP)`);
  });
}
