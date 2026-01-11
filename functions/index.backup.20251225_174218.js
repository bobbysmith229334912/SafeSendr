// functions/index.js
// SafeSendr backend – Firebase Cloud Functions (Gen 1, v1)
//
// HTTP Express API (apiV1):
//  GET    /health
//  GET    /debug/state
//  POST   /register
//  POST   /wallet/add-funds         (create Stripe PaymentIntent)
//  POST   /wallet/confirm-topup     (verify PI + credit wallet)
//  POST   /wallet/send              (P2P transfer + platform fee)
//  POST   /report-user
//  POST   /identity/create-session  (create Stripe Identity KYC session)
//  POST   /identity/check-status    (check Identity session + update kycStatus)
//
// Firestore collections:
//  - safesendr_users
//  - safesendr_transfers
//  - safesendr_reports
//  - safesendr_meta (platformFeeCents)
//  - safesendr_topups (processed PaymentIntents)
//
// User doc shape (safesendr_users):
//  {
//    userId: string,
//    email: string,
//    stripeCustomerId: string,
//    balanceCents: number,
//    status: "active" | "banned",
//    reportCount: number,
//    kycStatus: "unverified" | "pending" | "verified" | "failed",
//    kycSessionId: string | null,
//    createdAt: Timestamp,
//    updatedAt: Timestamp,
//  }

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

// Where Stripe Identity should send users back after verification.
const STRIPE_IDENTITY_RETURN_URL =
  "https://hardcoreamature.com/verification-success/";

// ---------------- Platform Fee Config ----------------
// Better than Cash App (example default 0.5%)
// - Cash App is often ~1%+ depending on feature.
// Tune these numbers anytime (single place).
const PLATFORM_FEE_PERCENT = 0.005; // 0.5%
const PLATFORM_FEE_MIN_CENTS = 1;

// Optional max fee cap for user friendliness / trust.
// Set to null to disable cap.
const PLATFORM_FEE_MAX_CENTS = 500; // $5 cap

// ---------------- Stripe Init (v1) ----------------
//
// Set once via CLI:
//   firebase functions:config:set stripe.secret_key="sk_live_XXXX"
//
let stripe;
(() => {
  try {
    const cfg = functions.config();
    if (cfg && cfg.stripe && cfg.stripe.secret_key) {
      const key = cfg.stripe.secret_key;
      const prefix = key.substring(0, 8);
      console.log(
        `✅ Stripe (v1) initialized from functions config. Key prefix: ${prefix}`
      );
      stripe = Stripe(key);
    } else {
      console.error(
        "❌ stripe.secret_key not set in functions config.\n" +
          'Run: firebase functions:config:set stripe.secret_key="sk_live_XXXX"'
      );
      stripe = null;
    }
  } catch (err) {
    console.error("❌ Error reading functions.config().stripe:", err);
    stripe = null;
  }
})();

// ---------------- Express App ----------------
const app = express();
app.use(cors({ origin: true }));
app.use(express.json());

// ---------------- Helpers ----------------

function computePlatformFeeCents(amountCents) {
  // percent fee
  let fee = Math.floor(amountCents * PLATFORM_FEE_PERCENT);

  // min fee
  fee = Math.max(PLATFORM_FEE_MIN_CENTS, fee);

  // optional cap
  if (PLATFORM_FEE_MAX_CENTS !== null && PLATFORM_FEE_MAX_CENTS !== undefined) {
    fee = Math.min(fee, PLATFORM_FEE_MAX_CENTS);
  }

  return fee;
}

async function getOrCreateMetaDoc() {
  const metaRef = db.collection("safesendr_meta").doc("global");
  const snap = await metaRef.get();
  if (!snap.exists) {
    const initial = { platformFeeCents: 0 };
    await metaRef.set(initial);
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

// ---------------- Routes ----------------

// Health check
app.get("/health", (req, res) => {
  res.json({
    ok: true,
    message: "SafeSendr backend (Firebase Functions) is running ✅",
  });
});

// Debug state (for you only – not for public clients)
app.get("/debug/state", async (req, res) => {
  try {
    const usersSnap = await db.collection("safesendr_users").get();
    const users = usersSnap.docs.map((d) => d.data());

    const meta = await getOrCreateMetaDoc();

    res.json({
      ok: true,
      count: users.length,
      users,
      platformFeeCents: meta.platformFeeCents || 0,
      platformFeeConfig: {
        percent: PLATFORM_FEE_PERCENT,
        minCents: PLATFORM_FEE_MIN_CENTS,
        maxCents: PLATFORM_FEE_MAX_CENTS,
      },
    });
  } catch (err) {
    console.error("debug/state error:", err);
    res.status(500).json({ error: err.message });
  }
});

// --------------------------------------------------
// POST /register  { userId, email }
// --------------------------------------------------
app.post("/register", async (req, res) => {
  try {
    const { userId, email } = req.body;

    if (!userId || !email) {
      return res.status(400).json({ error: "userId and email required" });
    }

    const userRef = db.collection("safesendr_users").doc(userId);
    const snap = await userRef.get();

    // If user already exists, just return it
    if (snap.exists) {
      const existing = snap.data();
      return res.json({ ok: true, user: existing });
    }

    if (!stripe) {
      return res.status(500).json({
        error:
          "Stripe is not configured. Make sure stripe.secret_key is set with `firebase functions:config:set stripe.secret_key=\"sk_live_XXXX\"` and redeploy.",
      });
    }

    // Create a Stripe Customer
    const customer = await stripe.customers.create({
      email,
      metadata: { safeSendrUserId: userId },
    });

    const now = admin.firestore.FieldValue.serverTimestamp();

    const newUser = {
      userId,
      email,
      stripeCustomerId: customer.id,
      balanceCents: 0,
      status: "active",
      reportCount: 0,

      // 🔐 KYC fields – start unverified
      kycStatus: "unverified", // "unverified" | "pending" | "verified" | "failed"
      kycSessionId: null,

      createdAt: now,
      updatedAt: now,
    };

    await userRef.set(newUser);

    res.json({ ok: true, user: newUser });
  } catch (err) {
    console.error("REGISTER ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// --------------------------------------------------
// KYC: Stripe Identity – Create verification session
// --------------------------------------------------
//
// POST /identity/create-session  { userId }
//
// 1. Validates user exists + status === "active"
// 2. Creates a Stripe Identity verification session (LIVE key)
// 3. Stores kycStatus: "pending" and kycSessionId on user
// 4. Returns verificationUrl + sessionId for the app
//
app.post("/identity/create-session", async (req, res) => {
  try {
    const { userId } = req.body;

    if (!userId) return res.status(400).json({ error: "userId is required" });

    if (!stripe) {
      return res.status(500).json({
        error:
          "Stripe is not configured. Make sure stripe.secret_key is set and redeploy.",
      });
    }

    const userObj = await getUserDoc(userId);
    if (!userObj) return res.status(404).json({ error: "User not found" });

    const { ref: userRef, data: user } = userObj;

    if (user.status !== "active") {
      return res
        .status(403)
        .json({ error: `User '${userId}' is not active (status: ${user.status})` });
    }

    const session = await stripe.identity.verificationSessions.create({
      type: "document",
      metadata: { safeSendrUserId: userId },
      options: {
        document: {
          allowed_types: ["driving_license", "passport", "id_card"],
        },
      },
      return_url: STRIPE_IDENTITY_RETURN_URL,
    });

    await userRef.update({
      kycStatus: "pending",
      kycSessionId: session.id,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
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
// KYC: Stripe Identity – Check verification session
// --------------------------------------------------
//
// POST /identity/check-status  { userId, sessionId }
//
// 1. Fetches Stripe Identity session
// 2. Verifies metadata.safeSendrUserId matches userId
// 3. Maps Stripe status -> app kycStatus
// 4. Updates Firestore user kycStatus/kycSessionId
// 5. Returns { ok, stripeStatus, kycStatus }
//
app.post("/identity/check-status", async (req, res) => {
  try {
    const { userId, sessionId } = req.body;

    if (!userId || !sessionId) {
      return res.status(400).json({ error: "userId and sessionId are required" });
    }

    if (!stripe) {
      return res.status(500).json({
        error:
          "Stripe is not configured. Make sure stripe.secret_key is set and redeploy.",
      });
    }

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

    const updates = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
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

    res.json({
      ok: true,
      stripeStatus,
      kycStatus: newKycStatus,
    });
  } catch (err) {
    console.error("IDENTITY CHECK-STATUS ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// --------------------------------------------------
// REAL TOP-UP FLOW (NO MORE FAKE BALANCE)
// --------------------------------------------------
//
// POST /wallet/add-funds  { userId, amountCents }
//
// 1. Validates user + status
// 2. Creates a Stripe PaymentIntent (card)
// 3. Returns clientSecret + paymentIntentId
//
app.post("/wallet/add-funds", async (req, res) => {
  try {
    const { userId, amountCents } = req.body;

    if (!userId || !amountCents) {
      return res.status(400).json({ error: "userId and amountCents required" });
    }

    if (!stripe) {
      return res.status(500).json({
        error:
          "Stripe is not configured. Make sure stripe.secret_key is set and redeploy.",
      });
    }

    const userRef = db.collection("safesendr_users").doc(userId);
    const snap = await userRef.get();
    if (!snap.exists) return res.status(404).json({ error: "User not found" });

    const user = snap.data();
    if (user.status !== "active") {
      return res.status(403).json({ error: `User status is ${user.status}` });
    }

    // Optional KYC gate later:
    // if (user.kycStatus !== "verified") return res.status(403).json({ error: "KYC not completed" });

    const customerId = user.stripeCustomerId;
    if (!customerId) {
      return res.status(400).json({ error: "User does not have a Stripe customer ID." });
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
// POST /wallet/confirm-topup  { userId, paymentIntentId }
// --------------------------------------------------
//
// 1. Fetch PaymentIntent from Stripe
// 2. Verify status === 'succeeded'
// 3. Verify metadata.safeSendrUserId matches userId
// 4. Ensure this paymentIntentId hasn't been processed before
// 5. Credit user's balanceCents by paymentIntent.amount
//
app.post("/wallet/confirm-topup", async (req, res) => {
  try {
    const { userId, paymentIntentId } = req.body;

    if (!userId || !paymentIntentId) {
      return res.status(400).json({ error: "userId and paymentIntentId required" });
    }

    if (!stripe) {
      return res.status(500).json({
        error:
          "Stripe is not configured. Make sure stripe.secret_key is set and redeploy.",
      });
    }

    const pi = await stripe.paymentIntents.retrieve(paymentIntentId);

    if (pi.status !== "succeeded") {
      return res.status(400).json({ error: `PaymentIntent not succeeded (status: ${pi.status})` });
    }

    const metaUserId = pi.metadata && pi.metadata.safeSendrUserId;
    if (!metaUserId || metaUserId !== userId) {
      return res.status(400).json({
        error: "PaymentIntent metadata.safeSendrUserId does not match provided userId",
      });
    }

    const amountCents = pi.amount;

    const userRef = db.collection("safesendr_users").doc(userId);
    const topupRef = db.collection("safesendr_topups").doc(paymentIntentId);

    let newBalance = 0;

    await db.runTransaction(async (tx) => {
      const [userSnap, topupSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(topupRef),
      ]);

      if (!userSnap.exists) throw new Error("User not found");

      if (topupSnap.exists) {
        const data = userSnap.data();
        newBalance = data.balanceCents || 0;
        return;
      }

      const user = userSnap.data();
      const currentBalance = user.balanceCents || 0;
      newBalance = currentBalance + amountCents;

      tx.update(userRef, {
        balanceCents: newBalance,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      tx.set(topupRef, {
        paymentIntentId,
        userId,
        amountCents,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });

    res.json({ ok: true, balanceCents: newBalance });
  } catch (err) {
    console.error("CONFIRM TOPUP ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// --------------------------------------------------
// POST /wallet/send  { fromUserId, toUserId, amountCents }
// --------------------------------------------------
app.post("/wallet/send", async (req, res) => {
  try {
    const { fromUserId, toUserId, amountCents } = req.body;

    if (!fromUserId || !toUserId || !amountCents) {
      return res.status(400).json({
        error: "fromUserId, toUserId, amountCents required",
      });
    }

    if (fromUserId === toUserId) {
      return res.status(400).json({ error: "Cannot send to yourself" });
    }

    // ✅ NEW: Percentage-based platform fee (better than Cash App)
    const feeCents = computePlatformFeeCents(amountCents);
    const totalDebit = amountCents + feeCents;

    const fromRef = db.collection("safesendr_users").doc(fromUserId);
    const toRef = db.collection("safesendr_users").doc(toUserId);
    const metaRef = db.collection("safesendr_meta").doc("global");

    let resultFromUser, resultToUser, resultFeeTotal;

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

      if (fromUser.status !== "active") {
        throw new Error(
          `User '${fromUserId}' is not active (status: ${fromUser.status})`
        );
      }
      if (toUser.status !== "active") {
        throw new Error(
          `User '${toUserId}' is not active (status: ${toUser.status})`
        );
      }

      // Optional KYC gate later:
      // if (fromUser.kycStatus && fromUser.kycStatus !== "verified") {
      //   throw new Error("Sender must complete KYC before sending funds");
      // }

      const fromBalance = fromUser.balanceCents || 0;
      const toBalance = toUser.balanceCents || 0;
      const platformFeeCents = meta.platformFeeCents || 0;

      if (fromBalance < totalDebit) throw new Error("Insufficient balance");

      const newFromBalance = fromBalance - totalDebit;
      const newToBalance = toBalance + amountCents;
      const newFeeTotal = platformFeeCents + feeCents;

      tx.update(fromRef, {
        balanceCents: newFromBalance,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      tx.update(toRef, {
        balanceCents: newToBalance,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      tx.set(
        metaRef,
        {
          platformFeeCents: newFeeTotal,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      const transferRef = db.collection("safesendr_transfers").doc();
      tx.set(transferRef, {
        id: transferRef.id,
        fromUserId,
        toUserId,
        amountCents,
        feeCents,
        feePercent: PLATFORM_FEE_PERCENT,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      resultFromUser = { ...fromUser, balanceCents: newFromBalance };
      resultToUser = { ...toUser, balanceCents: newToBalance };
      resultFeeTotal = newFeeTotal;
    });

    res.json({
      ok: true,
      fromUser: resultFromUser,
      toUser: resultToUser,
      platformFeeCents: resultFeeTotal,
      chargedFeeCents: feeCents,
      feePercent: PLATFORM_FEE_PERCENT,
    });
  } catch (err) {
    console.error("SEND ERROR:", err);
    res.status(400).json({ error: err.message });
  }
});

// --------------------------------------------------
// POST /report-user  { reporterId, reportedId, reason }
// --------------------------------------------------
app.post("/report-user", async (req, res) => {
  try {
    const { reporterId, reportedId, reason } = req.body;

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

    let updatedReported;
    let statusChanged = false;

    await db.runTransaction(async (tx) => {
      const reporterSnap = await tx.get(reporterRef);
      const reportedSnap = await tx.get(reportedRef);

      if (!reporterSnap.exists) throw new Error("Reporter not found");
      if (!reportedSnap.exists) throw new Error("Reported user not found");

      const reportedUser = reportedSnap.data();
      let reportCount = reportedUser.reportCount || 0;
      reportCount += 1;

      let newStatus = reportedUser.status || "active";
      if (reportCount >= 3 && newStatus !== "banned") {
        newStatus = "banned";
        statusChanged = true;
      }

      tx.update(reportedRef, {
        reportCount,
        status: newStatus,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const reportDoc = reportsRef.doc();
      tx.set(reportDoc, {
        id: reportDoc.id,
        reporterId,
        reportedId,
        reason,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        reportCountAfter: reportCount,
        statusAfter: newStatus,
      });

      updatedReported = { ...reportedUser, reportCount, status: newStatus };
    });

    res.json({
      ok: true,
      reportedUser: updatedReported,
      statusChanged,
      message: statusChanged
        ? `User '${reportedId}' is banned after 3 reports`
        : `User '${reportedId}' has ${updatedReported.reportCount} reports`,
      lastReason: reason,
    });
  } catch (err) {
    console.error("REPORT ERROR:", err);
    res.status(400).json({ error: err.message });
  }
});

// ---------- Export as Cloud Function (Gen 1) ----------
exports.apiV1 = functions.https.onRequest(app);
