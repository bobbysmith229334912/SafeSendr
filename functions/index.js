// functions/index.js
// SafeSendr / HCASend backend – Firebase Cloud Functions (Gen 1, v1)
//
// HTTP Express API (apiV1):
//  GET    /health
//  GET    /debug/state
//  POST   /register
//  POST   /wallet/add-funds         (create Stripe PaymentIntent)
//  POST   /wallet/confirm-topup     (verify PI + credit wallet) + (legacy amountCents)
//  POST   /wallet/send              (P2P transfer + platform fee %)
//  POST   /report-user
//  POST   /identity/create-session  (Stripe Identity verification session)
//  POST   /identity/check-status    (check session + update kycStatus)
//
// Firestore collections:
//  - safesendr_users
//  - safesendr_transfers
//  - safesendr_reports
//  - safesendr_reports_unique (NEW: prevent spam / unique reporters)
//  - safesendr_meta (platformFeeCents)
//  - safesendr_topups (processed PaymentIntents)
//  - safesendr_devices (NEW: device binding to prevent ban bypass)
//  - safesendr_limits (NEW: daily limits buckets)
//
// ✅ BACKWARD COMPATIBLE WITH RELEASED APP:
// - deviceId is OPTIONAL (does not break existing clients)
// - legacy confirm-topup { userId, amountCents } still works (with cap)
// - send response includes platformFeeCents = fee for THIS transfer (matches iOS model)
//
// Created by Bobby Smith
// Updated: hardened limits, anti-abuse reporting, optional device binding, fee response fix

"use strict";

const functions = require("firebase-functions/v1");
const admin = require("firebase-admin");
const express = require("express");
const cors = require("cors");
const Stripe = require("stripe");

// ---------------- Firebase Admin ----------------
admin.initializeApp();
const db = admin.firestore();

// ---------------- Config ----------------

// Where Stripe Identity should send users back after verification:
const STRIPE_IDENTITY_RETURN_URL =
  "https://hardcoreamature.com/verification-success/";

// ---------------- Platform Fee Config ----------------
// Transparent + tunable
const PLATFORM_FEE_PERCENT = 0.005; // 0.5%
const PLATFORM_FEE_MIN_CENTS = 1;
const PLATFORM_FEE_MAX_CENTS = 500; // $5 cap (null to disable)

// ---------------- Legacy Topup Safety Cap (released app) ----------------
const MAX_LEGACY_TOPUP_CENTS = 20000; // $200

// ---------------- Device Binding ----------------
// IMPORTANT: keep false so the released build does not break.
// If your iOS app already sends deviceId (stable Keychain UUID), you can later flip to true.
const REQUIRE_DEVICE_ID = false; // ✅ safe default

// ---------------- Daily Limits (anti-fraud) ----------------
// You can tune these without updating iOS (deploy functions only).

// Adds (topups)
const DAILY_TOPUP_CAP_UNVERIFIED_CENTS = 50000; // $500/day
const DAILY_TOPUP_CAP_VERIFIED_CENTS = 200000;  // $2000/day
const DAILY_TOPUP_COUNT_CAP = 10;

// Sends
const DAILY_SEND_CAP_UNVERIFIED_CENTS = 20000;  // $200/day
const DAILY_SEND_CAP_VERIFIED_CENTS = 200000;   // $2000/day
const DAILY_SEND_COUNT_CAP = 30;

// New account cooldown (seconds)
const NEW_ACCOUNT_SEND_COOLDOWN_SECONDS = 5 * 60; // 5 minutes

// Reporting threshold
const UNIQUE_REPORT_BAN_THRESHOLD = 3;
// Duplicate report window (prevents spam)
const DUPLICATE_REPORT_WINDOW_SECONDS = 24 * 60 * 60;

// ---------------- Stripe Init (functions.config) ----------------
//   firebase functions:config:set stripe.secret_key="sk_live_XXXX"
//   firebase deploy --only functions
let stripe = null;
(() => {
  try {
    const cfg = functions.config();
    const key = cfg && cfg.stripe && cfg.stripe.secret_key;
    if (!key) {
      console.error(
        "❌ stripe.secret_key not set in functions config.\n" +
          'Run: firebase functions:config:set stripe.secret_key="sk_live_XXXX"'
      );
      return;
    }
    console.log(
      `✅ Stripe initialized from functions config. Key prefix: ${String(key).slice(
        0,
        8
      )}`
    );
    stripe = Stripe(key);
  } catch (err) {
    console.error("❌ Error reading functions.config().stripe:", err);
    stripe = null;
  }
})();

// ---------------- Express App ----------------
const app = express();
app.use(cors({ origin: true }));
app.use(express.json({ limit: "1mb" }));

// ---------------- Helpers ----------------

function nowServerTimestamp() {
  return admin.firestore.FieldValue.serverTimestamp();
}

function toInt(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return NaN;
  return Math.trunc(n);
}

function requireStripe(res) {
  if (!stripe) {
    res.status(500).json({
      error:
        'Stripe is not configured. Set via: firebase functions:config:set stripe.secret_key="sk_live_XXXX" then redeploy.',
    });
    return false;
  }
  return true;
}

function computePlatformFeeCents(amountCents) {
  const amt = toInt(amountCents);
  if (!Number.isFinite(amt) || amt <= 0) return 0;

  let fee = Math.floor(amt * PLATFORM_FEE_PERCENT);
  fee = Math.max(PLATFORM_FEE_MIN_CENTS, fee);

  if (PLATFORM_FEE_MAX_CENTS !== null && PLATFORM_FEE_MAX_CENTS !== undefined) {
    fee = Math.min(fee, PLATFORM_FEE_MAX_CENTS);
  }
  return fee;
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function normalizeUserId(userId) {
  return String(userId || "").trim();
}

function normalizeDeviceId(deviceId) {
  // deviceId should be a stable app-generated ID stored in Keychain (NOT IDFA)
  return String(deviceId || "").trim();
}

function todayKeyUTC() {
  const d = new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}${m}${day}`; // YYYYMMDD
}

function secondsBetweenDates(a, b) {
  const ms = Math.abs(a.getTime() - b.getTime());
  return Math.floor(ms / 1000);
}

async function getOrCreateMetaDoc() {
  const metaRef = db.collection("safesendr_meta").doc("global");
  const snap = await metaRef.get();
  if (!snap.exists) {
    const initial = { platformFeeCents: 0, createdAt: nowServerTimestamp() };
    await metaRef.set(initial, { merge: true });
    return initial;
  }
  return snap.data();
}

async function getUserDoc(userId) {
  const userRef = db.collection("safesendr_users").doc(userId);
  const snap = await userRef.get();
  if (!snap.exists) return null;
  return { ref: userRef, data: snap.data() };
}

function assertActiveUser(userId, userData) {
  if (!userData) throw new Error(`User '${userId}' not found`);
  if ((userData.status || "active") !== "active") {
    throw new Error(
      `User '${userId}' is not active (status: ${userData.status})`
    );
  }
}

function isVerifiedUser(userData) {
  return String(userData.kycStatus || "unverified") === "verified";
}

function createdAtToDate(userData) {
  // Firestore Timestamp -> Date
  const ts = userData.createdAt;
  if (!ts) return null;
  if (typeof ts.toDate === "function") return ts.toDate();
  return null;
}

async function getDeviceDoc(deviceId) {
  const deviceRef = db.collection("safesendr_devices").doc(deviceId);
  const snap = await deviceRef.get();
  if (!snap.exists) return null;
  return { ref: deviceRef, data: snap.data() };
}

// If device is claimed, returns claimed userId.
// If that claimed account is banned, throws (so they can’t bypass).
async function enforceDeviceBindingOrReturnClaim(deviceId) {
  const deviceObj = await getDeviceDoc(deviceId);
  if (!deviceObj) return { claimedUserId: null, deviceObj: null };

  const claimedUserId = deviceObj.data.claimedUserId || null;
  if (!claimedUserId) return { claimedUserId: null, deviceObj };

  const userObj = await getUserDoc(claimedUserId);
  if (!userObj) return { claimedUserId: null, deviceObj };

  const status = String(userObj.data.status || "active");
  if (status !== "active") {
    throw new Error(`This device is locked (associated account is ${status}).`);
  }

  return { claimedUserId, deviceObj };
}

async function claimDeviceToUser(deviceId, userId) {
  const deviceRef = db.collection("safesendr_devices").doc(deviceId);
  await deviceRef.set(
    {
      deviceId,
      claimedUserId: userId,
      status: "active",
      createdAt: nowServerTimestamp(),
      updatedAt: nowServerTimestamp(),
    },
    { merge: true }
  );
}

// ---- Daily limits bucket (one doc per user per UTC day) ----
// safesendr_limits/{userId_YYYYMMDD}
function limitsDocId(userId) {
  return `${userId}_${todayKeyUTC()}`;
}

async function enforceAndBumpDailyLimits(tx, userId, kind, amountCents, countInc, verified) {
  // kind: "send" | "topup"
  const docRef = db.collection("safesendr_limits").doc(limitsDocId(userId));
  const snap = await tx.get(docRef);

  const data = snap.exists ? snap.data() : null;

  const cur = {
    sendCents: (data && data.sendCents) || 0,
    sendCount: (data && data.sendCount) || 0,
    topupCents: (data && data.topupCents) || 0,
    topupCount: (data && data.topupCount) || 0,
  };

  const sendCap = verified ? DAILY_SEND_CAP_VERIFIED_CENTS : DAILY_SEND_CAP_UNVERIFIED_CENTS;
  const topupCap = verified ? DAILY_TOPUP_CAP_VERIFIED_CENTS : DAILY_TOPUP_CAP_UNVERIFIED_CENTS;

  const next = { ...cur };

  if (kind === "send") {
    next.sendCents = cur.sendCents + amountCents;
    next.sendCount = cur.sendCount + countInc;

    if (next.sendCents > sendCap) {
      throw new Error("Daily send limit reached. Please try again tomorrow.");
    }
    if (next.sendCount > DAILY_SEND_COUNT_CAP) {
      throw new Error("Too many sends today. Please try again tomorrow.");
    }
  } else if (kind === "topup") {
    next.topupCents = cur.topupCents + amountCents;
    next.topupCount = cur.topupCount + countInc;

    if (next.topupCents > topupCap) {
      throw new Error("Daily top-up limit reached. Please try again tomorrow.");
    }
    if (next.topupCount > DAILY_TOPUP_COUNT_CAP) {
      throw new Error("Too many top-ups today. Please try again tomorrow.");
    }
  } else {
    throw new Error("Invalid limit category");
  }

  tx.set(
    docRef,
    {
      userId,
      dayUTC: todayKeyUTC(),
      ...next,
      updatedAt: nowServerTimestamp(),
      createdAt: snap.exists ? (data.createdAt || nowServerTimestamp()) : nowServerTimestamp(),
    },
    { merge: true }
  );

  return next;
}

// ---- Reporting anti-abuse ----
function uniqueReportDocId(reporterId, reportedId) {
  // One unique report per reporter->reported per day window (we enforce via timestamp)
  return `${reportedId}__${reporterId}`;
}

function isWithinSeconds(ts, seconds) {
  if (!ts || typeof ts.toDate !== "function") return false;
  const last = ts.toDate();
  const now = new Date();
  return secondsBetweenDates(last, now) <= seconds;
}

// ---------------- Routes ----------------

// Health check
app.get("/health", (req, res) => {
  res.json({
    ok: true,
    message: "SafeSendr backend (Firebase Functions) is running ✅",
  });
});

// Debug state (for you only – do not expose publicly)
app.get("/debug/state", async (req, res) => {
  try {
    const usersSnap = await db.collection("safesendr_users").limit(50).get();
    const users = usersSnap.docs.map((d) => d.data());
    const meta = await getOrCreateMetaDoc();

    const devicesSnap = await db.collection("safesendr_devices").limit(50).get();
    const devices = devicesSnap.docs.map((d) => d.data());

    const limitsSnap = await db.collection("safesendr_limits").limit(50).get();
    const limits = limitsSnap.docs.map((d) => d.data());

    res.json({
      ok: true,
      usersCount: usersSnap.size,
      usersPreview: users,
      devicesCount: devicesSnap.size,
      devicesPreview: devices,
      limitsCount: limitsSnap.size,
      limitsPreview: limits,
      platformFeeCents: meta.platformFeeCents || 0,
      platformFeeConfig: {
        percent: PLATFORM_FEE_PERCENT,
        minCents: PLATFORM_FEE_MIN_CENTS,
        maxCents: PLATFORM_FEE_MAX_CENTS,
      },
      stripeConfigured: !!stripe,
      requireDeviceId: REQUIRE_DEVICE_ID,
    });
  } catch (err) {
    console.error("debug/state error:", err);
    res.status(500).json({ error: err.message });
  }
});

// --------------------------------------------------
// POST /register  { userId, email, deviceId? }
// Behavior:
// - If deviceId is claimed -> return that user (auto sign-in) IF active, else device locked
// - If user exists -> return it and claim device (if provided)
// - If user new -> create stripe customer, create user, claim device (if provided)
// --------------------------------------------------
app.post("/register", async (req, res) => {
  try {
    const userId = normalizeUserId(req.body.userId);
    const email = normalizeEmail(req.body.email);
    const deviceId = normalizeDeviceId(req.body.deviceId);

    if (!userId || !email) {
      return res.status(400).json({ error: "userId and email required" });
    }
    if (REQUIRE_DEVICE_ID && !deviceId) {
      return res.status(400).json({ error: "deviceId is required" });
    }
    if (!requireStripe(res)) return;

    // If device already claimed, return the claimed user (auto sign-in)
    if (deviceId) {
      const { claimedUserId } = await enforceDeviceBindingOrReturnClaim(deviceId);
      if (claimedUserId) {
        const claimedUserObj = await getUserDoc(claimedUserId);
        if (!claimedUserObj) {
          return res.status(404).json({ error: "Claimed user not found" });
        }
        return res.json({ ok: true, user: claimedUserObj.data });
      }
    }

    const userRef = db.collection("safesendr_users").doc(userId);
    const snap = await userRef.get();

    // If user exists, claim device (first time) and return
    if (snap.exists) {
      if (deviceId) await claimDeviceToUser(deviceId, userId);
      return res.json({ ok: true, user: snap.data() });
    }

    // Create a Stripe Customer
    const customer = await stripe.customers.create({
      email,
      metadata: { safeSendrUserId: userId },
    });

    const newUser = {
      userId,
      email,
      stripeCustomerId: customer.id,
      balanceCents: 0,
      status: "active",

      // Reporting
      reportCount: 0,            // legacy field
      reportCountUnique: 0,      // NEW: unique reporter count

      // KYC
      kycStatus: "unverified",
      kycSessionId: null,

      createdAt: nowServerTimestamp(),
      updatedAt: nowServerTimestamp(),
    };

    await userRef.set(newUser);

    if (deviceId) await claimDeviceToUser(deviceId, userId);

    res.json({ ok: true, user: newUser });
  } catch (err) {
    console.error("REGISTER ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// --------------------------------------------------
// POST /identity/create-session  { userId }
// --------------------------------------------------
app.post("/identity/create-session", async (req, res) => {
  try {
    const userId = normalizeUserId(req.body.userId);
    if (!userId) return res.status(400).json({ error: "userId is required" });
    if (!requireStripe(res)) return;

    const userObj = await getUserDoc(userId);
    if (!userObj) return res.status(404).json({ error: "User not found" });

    const { ref: userRef, data: user } = userObj;
    assertActiveUser(userId, user);

    const session = await stripe.identity.verificationSessions.create({
      type: "document",
      metadata: { safeSendrUserId: userId },
      options: {
        document: { allowed_types: ["driving_license", "passport", "id_card"] },
      },
      return_url: STRIPE_IDENTITY_RETURN_URL,
    });

    await userRef.update({
      kycStatus: "pending",
      kycSessionId: session.id,
      updatedAt: nowServerTimestamp(),
    });

    res.json({
      ok: true,
      verificationUrl: session.url,
      sessionId: session.id,
    });
  } catch (err) {
    console.error("IDENTITY CREATE-SESSION ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// --------------------------------------------------
// POST /identity/check-status  { userId, sessionId }
// --------------------------------------------------
app.post("/identity/check-status", async (req, res) => {
  try {
    const userId = normalizeUserId(req.body.userId);
    const sessionId = String(req.body.sessionId || "").trim();

    if (!userId || !sessionId) {
      return res
        .status(400)
        .json({ error: "userId and sessionId are required" });
    }
    if (!requireStripe(res)) return;

    const userObj = await getUserDoc(userId);
    if (!userObj) return res.status(404).json({ error: "User not found" });

    const { ref: userRef, data: user } = userObj;

    const session = await stripe.identity.verificationSessions.retrieve(sessionId);

    const stripeStatus = session.status;
    const metaUserId = session.metadata && session.metadata.safeSendrUserId;

    if (!metaUserId || metaUserId !== userId) {
      return res.status(400).json({
        error: "Session metadata.safeSendrUserId does not match provided userId",
      });
    }

    // Stripe -> app status
    let newKycStatus = user.kycStatus || "unverified";
    if (stripeStatus === "verified") newKycStatus = "verified";
    else if (stripeStatus === "requires_input" || stripeStatus === "processing")
      newKycStatus = "pending";
    else if (
      stripeStatus === "canceled" ||
      stripeStatus === "expired" ||
      stripeStatus === "redacted"
    )
      newKycStatus = "failed";

    const updates = { updatedAt: nowServerTimestamp() };
    let shouldUpdate = false;

    if (user.kycStatus !== newKycStatus) {
      updates.kycStatus = newKycStatus;
      shouldUpdate = true;
    }
    if (user.kycSessionId !== sessionId) {
      updates.kycSessionId = sessionId;
      shouldUpdate = true;
    }

    if (shouldUpdate) await userRef.update(updates);

    res.json({ ok: true, stripeStatus, kycStatus: newKycStatus });
  } catch (err) {
    console.error("IDENTITY CHECK-STATUS ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// --------------------------------------------------
// POST /wallet/add-funds  { userId, amountCents }
// Creates Stripe PaymentIntent.
// NOTE: Limit checks happen at confirm-topup time for safety,
// but we can also do a quick pre-check here (non-binding).
// --------------------------------------------------
app.post("/wallet/add-funds", async (req, res) => {
  try {
    const userId = normalizeUserId(req.body.userId);
    const amountCents = toInt(req.body.amountCents);

    if (!userId || !Number.isFinite(amountCents) || amountCents <= 0) {
      return res
        .status(400)
        .json({ error: "userId and valid amountCents required" });
    }
    if (!requireStripe(res)) return;

    const userObj = await getUserDoc(userId);
    if (!userObj) return res.status(404).json({ error: "User not found" });

    const { data: user } = userObj;
    assertActiveUser(userId, user);

    const customerId = user.stripeCustomerId;
    if (!customerId) {
      return res
        .status(400)
        .json({ error: "User does not have a Stripe customer ID." });
    }

    const intent = await stripe.paymentIntents.create({
      amount: amountCents,
      currency: "usd",
      customer: customerId,
      automatic_payment_methods: { enabled: true },
      metadata: { safeSendrUserId: userId },
    });

    res.json({
      ok: true,
      clientSecret: intent.client_secret,
      paymentIntentId: intent.id,
    });
  } catch (err) {
    console.error("ADD FUNDS ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// --------------------------------------------------
// POST /wallet/confirm-topup
// Supports BOTH:
//   1) { userId, paymentIntentId }  (Stripe verified)
//   2) { userId, amountCents }      (Legacy path for released app)
// Adds daily limits + idempotency on paymentIntentId.
// --------------------------------------------------
app.post("/wallet/confirm-topup", async (req, res) => {
  try {
    const userId = normalizeUserId(req.body.userId);
    const paymentIntentId = String(req.body.paymentIntentId || "").trim();
    const legacyAmountCents = toInt(req.body.amountCents);

    if (!userId) {
      return res.status(400).json({ error: "userId is required" });
    }

    // -------------------------------
    // 1) Stripe verified path
    // -------------------------------
    if (paymentIntentId) {
      if (!requireStripe(res)) return;

      const pi = await stripe.paymentIntents.retrieve(paymentIntentId);

      if (pi.status !== "succeeded") {
        return res.status(400).json({
          error: `PaymentIntent not succeeded (status: ${pi.status})`,
        });
      }

      // Safety checks
      if (String(pi.currency || "").toLowerCase() !== "usd") {
        return res.status(400).json({ error: "Invalid PaymentIntent currency" });
      }

      const metaUserId = pi.metadata && pi.metadata.safeSendrUserId;
      if (!metaUserId || metaUserId !== userId) {
        return res.status(400).json({
          error:
            "PaymentIntent metadata.safeSendrUserId does not match provided userId",
        });
      }

      const amountCents = toInt(pi.amount);
      if (!Number.isFinite(amountCents) || amountCents <= 0) {
        return res.status(400).json({ error: "Invalid PaymentIntent amount" });
      }

      const userRef = db.collection("safesendr_users").doc(userId);
      const topupRef = db.collection("safesendr_topups").doc(paymentIntentId);

      let newBalance = 0;

      await db.runTransaction(async (tx) => {
        const [userSnap, topupSnap] = await Promise.all([
          tx.get(userRef),
          tx.get(topupRef),
        ]);

        if (!userSnap.exists) throw new Error("User not found");

        // Already processed -> return current balance
        if (topupSnap.exists) {
          const data = userSnap.data();
          newBalance = data.balanceCents || 0;
          return;
        }

        const user = userSnap.data();
        assertActiveUser(userId, user);

        // Enforce daily topup limits (verified vs unverified)
        const verified = isVerifiedUser(user);
        await enforceAndBumpDailyLimits(tx, userId, "topup", amountCents, 1, verified);

        const currentBalance = user.balanceCents || 0;
        newBalance = currentBalance + amountCents;

        tx.update(userRef, {
          balanceCents: newBalance,
          updatedAt: nowServerTimestamp(),
        });

        tx.set(topupRef, {
          paymentIntentId,
          userId,
          amountCents,
          createdAt: nowServerTimestamp(),
        });
      });

      return res.json({ ok: true, balanceCents: newBalance });
    }

    // -------------------------------
    // 2) Legacy path: released app sends { userId, amountCents }
    // -------------------------------
    if (!Number.isFinite(legacyAmountCents) || legacyAmountCents <= 0) {
      return res
        .status(400)
        .json({ error: "userId and valid amountCents required" });
    }

    if (legacyAmountCents > MAX_LEGACY_TOPUP_CENTS) {
      return res.status(400).json({ error: "Top up amount too large" });
    }

    const userRef = db.collection("safesendr_users").doc(userId);
    let newBalance = 0;

    await db.runTransaction(async (tx) => {
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists) throw new Error("User not found");

      const user = userSnap.data();
      assertActiveUser(userId, user);

      // Enforce daily topup limits even for legacy credits
      const verified = isVerifiedUser(user);
      await enforceAndBumpDailyLimits(tx, userId, "topup", legacyAmountCents, 1, verified);

      const currentBalance = user.balanceCents || 0;
      newBalance = currentBalance + legacyAmountCents;

      tx.update(userRef, {
        balanceCents: newBalance,
        updatedAt: nowServerTimestamp(),
      });
    });

    return res.json({ ok: true, balanceCents: newBalance });
  } catch (err) {
    console.error("CONFIRM TOPUP ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// --------------------------------------------------
// POST /wallet/send  { fromUserId, toUserId, amountCents }
// IMPORTANT:
// - platformFeeCents = fee charged THIS transfer (matches iOS model)
// - lifetimePlatformFeeCents returned separately
// - Adds anti-fraud: daily limits + new account cooldown
// --------------------------------------------------
app.post("/wallet/send", async (req, res) => {
  try {
    const fromUserId = normalizeUserId(req.body.fromUserId);
    const toUserId = normalizeUserId(req.body.toUserId);
    const amountCents = toInt(req.body.amountCents);

    if (
      !fromUserId ||
      !toUserId ||
      !Number.isFinite(amountCents) ||
      amountCents <= 0
    ) {
      return res.status(400).json({
        error: "fromUserId, toUserId, valid amountCents required",
      });
    }

    if (fromUserId === toUserId) {
      return res.status(400).json({ error: "Cannot send to yourself" });
    }

    const feeCents = computePlatformFeeCents(amountCents);
    const totalDebit = amountCents + feeCents;

    const fromRef = db.collection("safesendr_users").doc(fromUserId);
    const toRef = db.collection("safesendr_users").doc(toUserId);
    const metaRef = db.collection("safesendr_meta").doc("global");

    let resultFromUser = null;
    let resultToUser = null;
    let lifetimeFeeTotal = 0;

    await db.runTransaction(async (tx) => {
      const [fromSnap, toSnap, metaSnap] = await Promise.all([
        tx.get(fromRef),
        tx.get(toRef),
        tx.get(metaRef),
      ]);

      if (!fromSnap.exists) throw new Error("Sender not found");
      if (!toSnap.exists) throw new Error("Recipient not found");

      const fromUser = fromSnap.data();
      const toUser = toSnap.data();
      const meta = metaSnap.exists ? metaSnap.data() : { platformFeeCents: 0 };

      assertActiveUser(fromUserId, fromUser);
      assertActiveUser(toUserId, toUser);

      // New-account cooldown (unverified accounts)
      const created = createdAtToDate(fromUser);
      if (created) {
        const ageSeconds = secondsBetweenDates(created, new Date());
        const verified = isVerifiedUser(fromUser);
        if (!verified && ageSeconds < NEW_ACCOUNT_SEND_COOLDOWN_SECONDS) {
          throw new Error("New account protection: please wait a few minutes before sending.");
        }
      }

      // Enforce daily send limits (verified vs unverified)
      const verifiedSender = isVerifiedUser(fromUser);
      await enforceAndBumpDailyLimits(tx, fromUserId, "send", amountCents, 1, verifiedSender);

      const fromBalance = fromUser.balanceCents || 0;
      const toBalance = toUser.balanceCents || 0;
      const platformFeeCents = meta.platformFeeCents || 0;

      if (fromBalance < totalDebit) throw new Error("Insufficient balance");

      const newFromBalance = fromBalance - totalDebit;
      const newToBalance = toBalance + amountCents;
      const newFeeTotal = platformFeeCents + feeCents;

      tx.update(fromRef, {
        balanceCents: newFromBalance,
        updatedAt: nowServerTimestamp(),
      });

      tx.update(toRef, {
        balanceCents: newToBalance,
        updatedAt: nowServerTimestamp(),
      });

      tx.set(
        metaRef,
        { platformFeeCents: newFeeTotal, updatedAt: nowServerTimestamp() },
        { merge: true }
      );

      // Record transfer
      const transferRef = db.collection("safesendr_transfers").doc();
      tx.set(transferRef, {
        id: transferRef.id,
        fromUserId,
        toUserId,
        amountCents,
        feeCents,
        feePercent: PLATFORM_FEE_PERCENT,
        createdAt: nowServerTimestamp(),
      });

      resultFromUser = { ...fromUser, balanceCents: newFromBalance };
      resultToUser = { ...toUser, balanceCents: newToBalance };
      lifetimeFeeTotal = newFeeTotal;
    });

    // ✅ MATCH iOS MODEL:
    // SendResponse.platformFeeCents should be the fee charged for THIS transfer.
    res.json({
      ok: true,
      fromUser: resultFromUser,
      toUser: resultToUser,
      platformFeeCents: feeCents, // ✅ fee for THIS transfer
      lifetimePlatformFeeCents: lifetimeFeeTotal,
      feePercent: PLATFORM_FEE_PERCENT,
    });
  } catch (err) {
    console.error("SEND ERROR:", err);
    res.status(400).json({ error: err.message });
  }
});

// --------------------------------------------------
// POST /report-user  { reporterId, reportedId, reason }
// Improvements:
// - Prevent spam: only 1 “counting” report per reporter->reported per 24h window
// - Ban after UNIQUE_REPORT_BAN_THRESHOLD unique reporters
// - Keeps legacy fields (reportCount) for compatibility
// --------------------------------------------------
app.post("/report-user", async (req, res) => {
  try {
    const reporterId = normalizeUserId(req.body.reporterId);
    const reportedId = normalizeUserId(req.body.reportedId);
    const reason = String(req.body.reason || "").trim();

    if (!reporterId || !reportedId || !reason) {
      return res.status(400).json({
        error: "reporterId, reportedId, reason required",
      });
    }

    if (reporterId === reportedId) {
      return res.status(400).json({ error: "Cannot report yourself" });
    }

    const reporterRef = db.collection("safesendr_users").doc(reporterId);
    const reportedRef = db.collection("safesendr_users").doc(reportedId);

    const reportsRef = db.collection("safesendr_reports");
    const uniqueRef = db
      .collection("safesendr_reports_unique")
      .doc(uniqueReportDocId(reporterId, reportedId));

    let updatedReported = null;
    let statusChanged = false;
    let counted = false;

    await db.runTransaction(async (tx) => {
      const [reporterSnap, reportedSnap, uniqueSnap] = await Promise.all([
        tx.get(reporterRef),
        tx.get(reportedRef),
        tx.get(uniqueRef),
      ]);

      if (!reporterSnap.exists) throw new Error("Reporter not found");
      if (!reportedSnap.exists) throw new Error("Reported user not found");

      const reportedUser = reportedSnap.data();
      const reporterUser = reporterSnap.data();

      // If reporter is banned, they can't weaponize reports
      assertActiveUser(reporterId, reporterUser);

      // Check duplicate window
      if (uniqueSnap.exists) {
        const u = uniqueSnap.data();
        if (isWithinSeconds(u.lastCountedAt, DUPLICATE_REPORT_WINDOW_SECONDS)) {
          // Still log the report (for audit), but do NOT increment counts
          const reportDoc = reportsRef.doc();
          tx.set(reportDoc, {
            id: reportDoc.id,
            reporterId,
            reportedId,
            reason,
            createdAt: nowServerTimestamp(),
            counted: false,
            note: "Duplicate window (no increment)",
          });

          updatedReported = { ...reportedUser };
          counted = false;
          return;
        }
      }

      // Counted report (unique within window)
      counted = true;

      // Legacy count
      let reportCount = reportedUser.reportCount || 0;
      reportCount += 1;

      // Unique reporter count
      let uniqueCount = reportedUser.reportCountUnique || 0;
      uniqueCount += 1;

      let newStatus = reportedUser.status || "active";
      if (uniqueCount >= UNIQUE_REPORT_BAN_THRESHOLD && newStatus !== "banned") {
        newStatus = "banned";
        statusChanged = true;
      }

      tx.update(reportedRef, {
        reportCount,
        reportCountUnique: uniqueCount,
        status: newStatus,
        updatedAt: nowServerTimestamp(),
      });

      // Update unique reporter doc
      tx.set(
        uniqueRef,
        {
          reporterId,
          reportedId,
          lastCountedAt: nowServerTimestamp(),
          updatedAt: nowServerTimestamp(),
          createdAt: uniqueSnap.exists ? (uniqueSnap.data().createdAt || nowServerTimestamp()) : nowServerTimestamp(),
        },
        { merge: true }
      );

      // Log report
      const reportDoc = reportsRef.doc();
      tx.set(reportDoc, {
        id: reportDoc.id,
        reporterId,
        reportedId,
        reason,
        createdAt: nowServerTimestamp(),
        counted: true,
        reportCountAfter: reportCount,
        reportCountUniqueAfter: uniqueCount,
        statusAfter: newStatus,
      });

      updatedReported = {
        ...reportedUser,
        reportCount,
        reportCountUnique: uniqueCount,
        status: newStatus,
      };
    });

    res.json({
      ok: true,
      reportedUser: updatedReported,
      statusChanged,
      counted,
      message: statusChanged
        ? `User '${reportedId}' is banned after ${UNIQUE_REPORT_BAN_THRESHOLD} unique reports`
        : counted
        ? `User '${reportedId}' has ${updatedReported.reportCountUnique || 0} unique reports`
        : `Report recorded (duplicate window; no increment).`,
      lastReason: reason,
    });
  } catch (err) {
    console.error("REPORT ERROR:", err);
    res.status(400).json({ error: err.message });
  }
});

// ---------- Export as Cloud Function (Gen 1) ----------
exports.apiV1 = functions.https.onRequest(app);
