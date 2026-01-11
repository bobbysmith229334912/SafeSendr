// server.js
// SafeSendr backend v5 – Firestore persistence with local service account JSON
//
// Uses:
//  - Stripe (TEST secret from .env)
//  - Firebase Admin (service account JSON in this folder)
//  - Firestore for users, balances, bans, and platform fees

require("dotenv").config();
const express = require("express");
const Stripe = require("stripe");
const admin = require("firebase-admin");

// ============================
// Stripe setup
// ============================
console.log(">> SafeSendr server starting…");

// Initialize Stripe with your TEST secret key from .env
const stripeSecretKey = process.env.STRIPE_SECRET_KEY;
if (!stripeSecretKey) {
  console.error("❌ STRIPE_SECRET_KEY is missing from .env");
  process.exit(1);
}
const stripe = Stripe(stripeSecretKey);

// ============================
// Firebase Admin / Firestore setup
// ============================
//
// We use a local JSON file: ./safesendr-firebase-key.json
// Put your downloaded service account JSON in this folder with that name.
//
let serviceAccount;
try {
  serviceAccount = require("./safesendr-firebase-key.json");
} catch (err) {
  console.error("❌ Could not load ./safesendr-firebase-key.json");
  console.error("Make sure the service account JSON is in the backend folder.");
  console.error(err);
  process.exit(1);
}

try {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
  console.log(">> Firebase Admin initialized with local service account JSON");
} catch (err) {
  console.error("❌ Firebase Admin init error:", err);
  process.exit(1);
}

const db = admin.firestore();
const usersCollection = db.collection("users");
const platformDocRef = db.collection("meta").doc("platform");

// ============================
// Express app setup
// ============================
const app = express();
app.use(express.json());

const port = process.env.PORT || 4242;

// ============================
// Helper: get user from Firestore
// ============================
async function getUserOrError(userId, res, options = { mustBeActive: true }) {
  const snap = await usersCollection.doc(userId).get();
  if (!snap.exists) {
    res.status(404).json({ error: `User '${userId}' not found` });
    return null;
  }
  const user = snap.data();

  if (options.mustBeActive && user.status !== "active") {
    res
      .status(403)
      .json({ error: `User '${userId}' is not active (status: ${user.status})` });
    return null;
  }

  return user;
}

// ============================
// Helper: initialize platform meta if missing
// ============================
async function ensurePlatformDoc() {
  const snap = await platformDocRef.get();
  if (!snap.exists) {
    await platformDocRef.set({
      platformFeeCents: 0,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { platformFeeCents: 0 };
  }
  return snap.data();
}

// ============================
// Health route
// ============================
app.get("/health", async (req, res) => {
  console.log(">> GET /health");
  await ensurePlatformDoc();
  res.json({
    ok: true,
    message: "SafeSendr backend (Firestore) is running ✅",
  });
});

// ============================
// Register SafeSendr User
// ============================
app.post("/register", async (req, res) => {
  console.log(">> POST /register body:", req.body);

  try {
    const { userId, email } = req.body;

    if (!userId || !email) {
      return res.status(400).json({ error: "userId and email required" });
    }

    const userRef = usersCollection.doc(userId);
    const existing = await userRef.get();

    if (existing.exists) {
      const data = existing.data();
      console.log(">> /register: user already exists:", data);
      return res.json({ ok: true, user: data });
    }

    console.log(">> /register: creating Stripe customer for:", email);
    const customer = await stripe.customers.create({
      email,
      metadata: {
        safeSendrUserId: userId,
      },
    });

    const now = admin.firestore.FieldValue.serverTimestamp();
    const newUser = {
      userId,
      email,
      stripeCustomerId: customer.id,
      balanceCents: 0,
      status: "active",
      reportCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    await userRef.set(newUser);
    console.log(">> /register: new user saved to Firestore:", newUser);

    res.json({ ok: true, user: newUser });
  } catch (err) {
    console.error("REGISTER ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// ============================
// Wallet: Add Funds (create PaymentIntent)
// ============================
app.post("/wallet/add-funds", async (req, res) => {
  console.log(">> POST /wallet/add-funds body:", req.body);

  try {
    const { userId, amountCents } = req.body;

    if (!userId || !amountCents) {
      return res.status(400).json({ error: "userId and amountCents required" });
    }

    const user = await getUserOrError(userId, res, { mustBeActive: true });
    if (!user) return;

    console.log(
      `>> Creating PaymentIntent for user ${userId}, amount ${amountCents} cents`
    );

    const paymentIntent = await stripe.paymentIntents.create({
      amount: amountCents,
      currency: "usd",
      customer: user.stripeCustomerId,
      automatic_payment_methods: { enabled: true },
      metadata: {
        safeSendrUserId: userId,
        purpose: "wallet_topup",
      },
    });

    res.json({
      ok: true,
      clientSecret: paymentIntent.client_secret,
    });
  } catch (err) {
    console.error("ADD-FUNDS ERROR:", err);
    res.status(500).json({ error: err.message });
  }
});

// ============================
// Wallet: Confirm Topup (SIMULATION)
// ============================
app.post("/wallet/confirm-topup", async (req, res) => {
  console.log(">> POST /wallet/confirm-topup body:", req.body);

  try {
    const { userId, amountCents } = req.body;

    if (!userId || !amountCents) {
      return res.status(400).json({ error: "userId and amountCents required" });
    }

    const userRef = usersCollection.doc(userId);

    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists) {
        throw new Error(`User '${userId}' not found`);
      }
      const user = snap.data();
      if (user.status !== "active") {
        throw new Error(
          `User '${userId}' is not active (status: ${user.status})`
        );
      }

      const newBalance = (user.balanceCents || 0) + amountCents;

      tx.update(userRef, {
        balanceCents: newBalance,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      return newBalance;
    });

    console.log(`>> /confirm-topup: user ${userId} new balance = ${result} cents`);

    res.json({
      ok: true,
      balanceCents: result,
    });
  } catch (err) {
    console.error("CONFIRM-TOPUP ERROR:", err);
    if (err.message && err.message.startsWith("User '")) {
      return res.status(404).json({ error: err.message });
    }
    res.status(500).json({ error: err.message });
  }
});

// ============================
// Wallet: Send money (with $0.01 fee)
// ============================
app.post("/wallet/send", async (req, res) => {
  console.log(">> POST /wallet/send body:", req.body);

  try {
    const { fromUserId, toUserId, amountCents } = req.body;

    if (!fromUserId || !toUserId || !amountCents) {
      return res
        .status(400)
        .json({ error: "fromUserId, toUserId, amountCents required" });
    }

    if (fromUserId === toUserId) {
      return res.status(400).json({ error: "Cannot send to self" });
    }

    const senderRef = usersCollection.doc(fromUserId);
    const receiverRef = usersCollection.doc(toUserId);
    const feeCents = 1;

    const txResult = await db.runTransaction(async (tx) => {
      const [senderSnap, receiverSnap, platformSnap] = await Promise.all([
        tx.get(senderRef),
        tx.get(receiverRef),
        tx.get(platformDocRef),
      ]);

      if (!senderSnap.exists) {
        throw new Error(`Sender '${fromUserId}' not found`);
      }
      if (!receiverSnap.exists) {
        throw new Error(`Receiver '${toUserId}' not found`);
      }

      const sender = senderSnap.data();
      const receiver = receiverSnap.data();

      if (sender.status !== "active") {
        throw new Error(
          `User '${fromUserId}' is not active (status: ${sender.status})`
        );
      }
      if (receiver.status !== "active") {
        throw new Error(
          `User '${toUserId}' is not active (status: ${receiver.status})`
        );
      }

      const totalDebit = amountCents + feeCents;
      if ((sender.balanceCents || 0) < totalDebit) {
        throw new Error("Insufficient balance");
      }

      const newSenderBalance = sender.balanceCents - totalDebit;
      const newReceiverBalance = (receiver.balanceCents || 0) + amountCents;

      let platformFee = 0;
      if (!platformSnap.exists) {
        platformFee = feeCents;
        tx.set(platformDocRef, {
          platformFeeCents: platformFee,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      } else {
        const data = platformSnap.data();
        platformFee = (data.platformFeeCents || 0) + feeCents;
        tx.update(platformDocRef, {
          platformFeeCents: platformFee,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }

      tx.update(senderRef, {
        balanceCents: newSenderBalance,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.update(receiverRef, {
        balanceCents: newReceiverBalance,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      return {
        sender: { ...sender, balanceCents: newSenderBalance },
        receiver: { ...receiver, balanceCents: newReceiverBalance },
        platformFeeCents: platformFee,
      };
    });

    console.log(
      `>> /wallet/send: ${fromUserId} sent ${amountCents} to ${toUserId} (fee 1 cent)`
    );
    console.log(
      `>> Sender: ${txResult.sender.balanceCents}, Receiver: ${txResult.receiver.balanceCents}, Platform fees: ${txResult.platformFeeCents}`
    );

    res.json({
      ok: true,
      fromUser: txResult.sender,
      toUser: txResult.receiver,
      platformFeeCents: txResult.platformFeeCents,
    });
  } catch (err) {
    console.error("SEND ERROR:", err);
    const msg = err.message || "";
    if (msg.startsWith("Sender '") || msg.startsWith("Receiver '")) {
      return res.status(404).json({ error: msg });
    }
    if (msg === "Insufficient balance") {
      return res.status(400).json({ error: msg });
    }
    res.status(500).json({ error: msg });
  }
});

// ============================
// Safety: Report user (3-strike auto-ban)
// ============================
app.post("/report-user", async (req, res) => {
  console.log(">> POST /report-user body:", req.body);

  try {
    const { reporterId, reportedId, reason } = req.body;

    if (!reporterId || !reportedId) {
      return res
        .status(400)
        .json({ error: "reporterId and reportedId required" });
    }

    if (reporterId === reportedId) {
      return res
        .status(400)
        .json({ error: "User cannot report themselves" });
    }

    const reporterRef = usersCollection.doc(reporterId);
    const reportedRef = usersCollection.doc(reportedId);

    const result = await db.runTransaction(async (tx) => {
      const [reporterSnap, reportedSnap] = await Promise.all([
        tx.get(reporterRef),
        tx.get(reportedRef),
      ]);

      if (!reporterSnap.exists) {
        throw new Error("Reporter not found");
      }
      if (!reportedSnap.exists) {
        throw new Error("Reported user not found");
      }

      const reportedUser = reportedSnap.data();
      let newCount = (reportedUser.reportCount || 0) + 1;
      let newStatus = reportedUser.status;

      let statusChanged = false;
      if (newCount >= 3 && reportedUser.status !== "banned") {
        newStatus = "banned";
        statusChanged = true;
      }

      tx.update(reportedRef, {
        reportCount: newCount,
        status: newStatus,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      return {
        reportedUser: { ...reportedUser, reportCount: newCount, status: newStatus },
        statusChanged,
      };
    });

    console.log(
      `>> /report-user: ${reportedId} reportCount=${result.reportedUser.reportCount}, status=${result.reportedUser.status}`
    );

    res.json({
      ok: true,
      reportedUser: result.reportedUser,
      statusChanged: result.statusChanged,
      message: result.statusChanged
        ? `User '${result.reportedUser.userId}' is banned after ${result.reportedUser.reportCount} reports`
        : `User '${result.reportedUser.userId}' has ${result.reportedUser.reportCount} reports`,
      lastReason: reason || null,
    });
  } catch (err) {
    console.error("REPORT ERROR:", err);
    const msg = err.message || "";
    if (msg === "Reporter not found" || msg === "Reported user not found") {
      return res.status(404).json({ error: msg });
    }
    res.status(500).json({ error: msg });
  }
});

// ============================
// Debug routes
// ============================
app.get("/debug/users", async (req, res) => {
  const snap = await usersCollection.get();
  const users = snap.docs.map((d) => d.data());
  res.json({
    count: users.length,
    users,
  });
});

app.get("/debug/state", async (req, res) => {
  const [usersSnap, platformSnap] = await Promise.all([
    usersCollection.get(),
    platformDocRef.get(),
  ]);

  const users = usersSnap.docs.map((d) => d.data());
  const platform = platformSnap.exists
    ? platformSnap.data()
    : { platformFeeCents: 0 };

  res.json({
    count: users.length,
    users,
    platformFeeCents: platform.platformFeeCents || 0,
  });
});

// ============================
// Start the server
// ============================
app.listen(port, () => {
  console.log(
    `>> SafeSendr backend (Firestore) listening on http://localhost:${port}`
  );
});
