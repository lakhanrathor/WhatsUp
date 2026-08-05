/**
 * End-to-end check of email-OTP sign-up. Runs against a server booted by
 * _boot.cjs, which captures the code instead of emailing it. Removes every probe
 * account and pending verification afterwards.
 */
import puppeteer from "puppeteer-core";
import mongoose from "mongoose";
import fs from "node:fs";
import "dotenv/config";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = "http://localhost:5000";
const PASSWORD = "probe-pass-9182";
const STAMP = String(process.pid);
const EMAIL = `otp.probe.${STAMP}@probe.test`;
const USERNAME = `OtpProbe${STAMP}`;

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  — ${extra}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const codeFor = (email) => {
  const all = JSON.parse(fs.readFileSync("_codes.json", "utf8"));
  return all[email]?.code || null;
};

async function typeInto(page, selector, value) {
  await page.waitForSelector(selector, { visible: true });
  await page.click(selector);
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await page.type(selector, value, { delay: 8 });
}

const heading = (page) =>
  page.evaluate(() => document.querySelector(".auth__title")?.textContent.trim() || "");
const errorText = (page) =>
  page.evaluate(() => document.querySelector(".auth__error")?.textContent.trim() || "");
const boxes = (page) =>
  page.evaluate(() => [...document.querySelectorAll(".otp__box")].map((b) => b.value).join(""));

/** Calls the API from inside the page so cookies/headers match the real client. */
const apiPost = (page, path, body) =>
  page.evaluate(
    async (p, b) => {
      const res = await fetch(`/api${p}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(b),
      });
      let payload = null;
      try {
        payload = await res.json();
      } catch {}
      return { status: res.status, payload };
    },
    path,
    body
  );

async function fillDetails(page, { email = EMAIL, username = USERNAME } = {}) {
  await typeInto(page, "#signup-username", username);
  await typeInto(page, "#signup-email", email);
  await typeInto(page, 'input[placeholder="At least 6 characters"]', PASSWORD);
  await page.click('button[type="submit"]');
}

async function main() {
  const browser = await puppeteer.launch({
    executablePath: EDGE,
    headless: "new",
    args: ["--no-sandbox"],
    defaultViewport: { width: 1440, height: 900 },
  });

  const errors = [];
  const page = await browser.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));

  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection;
  const baseline = await db.collection("users").countDocuments();

  try {
    /* ================= 1. the account is NOT created at step 1 ============ */
    await page.goto(`${BASE}/signup`, { waitUntil: "networkidle2" });
    check("step 1 asks for a code, not an account", await page.evaluate(() =>
      document.querySelector('button[type="submit"]')?.textContent.includes("Send verification code")
    ));

    await fillDetails(page);
    await page.waitForFunction(
      () => document.querySelector(".auth__title")?.textContent.includes("Confirm your email"),
      { timeout: 20000 }
    );
    check("submitting details moves to the code step", (await heading(page)) === "Confirm your email");
    check(
      "the code step names the address",
      await page.evaluate(
        (mail) => document.querySelector(".auth__subtitle")?.textContent.includes(mail),
        EMAIL
      )
    );
    check("six code boxes are rendered", (await page.$$(".otp__box")).length === 6);
    check(
      "no account exists until the code is confirmed",
      (await db.collection("users").countDocuments({ email: EMAIL })) === 0
    );
    check(
      "a pending verification was stored",
      (await db.collection("emailverifications").countDocuments({ email: EMAIL })) === 1
    );

    const stored = await db.collection("emailverifications").findOne({ email: EMAIL });
    check(
      "the code is hashed at rest, not stored in the clear",
      typeof stored.codeHash === "string" &&
        stored.codeHash.startsWith("$2") &&
        !JSON.stringify(stored).includes(codeFor(EMAIL))
    );

    /* ================= 2. server refuses an unverified signup ============ */
    let res = await apiPost(page, "/auth/signup", {
      username: `Bypass${STAMP}`,
      email: `bypass.${STAMP}@probe.test`,
      password: PASSWORD,
    });
    check("signup without a token is refused", res.status === 403, `${res.status} ${res.payload?.message || ""}`);
    check(
      "the bypass attempt created nothing",
      (await db.collection("users").countDocuments({ email: `bypass.${STAMP}@probe.test` })) === 0
    );

    res = await apiPost(page, "/auth/signup", {
      username: `Forged${STAMP}`,
      email: `forged.${STAMP}@probe.test`,
      password: PASSWORD,
      verificationToken: "not.a.real.token",
    });
    check("a forged token is refused", res.status === 403, `${res.status}`);

    /* ================= 3. wrong code ===================================== */
    const real = codeFor(EMAIL);
    check("a 6-digit code was generated", /^\d{6}$/.test(real || ""), real ? "captured" : "missing");

    const wrong = String((Number(real) + 1) % 1000000).padStart(6, "0");
    await page.click(".otp__box");
    await page.keyboard.type(wrong, { delay: 20 });
    await page.waitForFunction(() => document.querySelector(".auth__error"), { timeout: 15000 });
    const wrongMsg = await errorText(page);
    check("a wrong code is rejected", /isn't right/i.test(wrongMsg), wrongMsg);
    check("it says how many tries are left", /tries? left/i.test(wrongMsg), wrongMsg);
    check("it stays on the code step", (await heading(page)) === "Confirm your email");
    check(
      "still no account after a wrong code",
      (await db.collection("users").countDocuments({ email: EMAIL })) === 0
    );
    check(
      "the wrong guess was counted",
      (await db.collection("emailverifications").findOne({ email: EMAIL }))?.attempts === 1
    );

    /* ================= 4. resend is rate limited ========================= */
    const resendLabel = await page.evaluate(
      () =>
        [...document.querySelectorAll("button")].find((b) =>
          b.textContent.includes("Resend code")
        )?.textContent.trim() || ""
    );
    check("resend shows a countdown", /Resend code in \d+s/.test(resendLabel), resendLabel);
    const resendDisabled = await page.evaluate(
      () =>
        [...document.querySelectorAll("button")].find((b) =>
          b.textContent.includes("Resend code")
        )?.disabled
    );
    check("resend is disabled during the cooldown", resendDisabled === true);

    res = await apiPost(page, "/auth/request-code", { email: EMAIL, username: USERNAME });
    check("the server enforces the cooldown too", res.status === 429, `${res.status} ${res.payload?.message || ""}`);

    /* ================= 5. paste fills every box ========================== */
    // Clear the boxes, then paste the real code in one go.
    for (let i = 0; i < 8; i += 1) await page.keyboard.press("Backspace");
    await page.evaluate(() => {
      document.querySelectorAll(".otp__box")[0].focus();
    });
    await page.evaluate((value) => {
      const box = document.querySelectorAll(".otp__box")[0];
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      ).set;
      setter.call(box, value);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }, real);
    await sleep(500);
    check("a pasted code spreads across all six boxes", (await boxes(page)) === real, await boxes(page));

    /* ================= 6. it signs in and cleans up ====================== */
    await page.waitForSelector(".side-action--primary", { visible: true, timeout: 30000 });
    check("a correct code creates the account and signs in", true);

    const created = await db.collection("users").findOne({ email: EMAIL });
    check("the account was stored", Boolean(created));
    check("it records when the email was verified", Boolean(created?.emailVerifiedAt));
    check(
      "the account still has its encryption identity",
      Boolean(created?.publicKey) && Boolean(created?.keySalt)
    );
    check(
      "the pending verification was consumed",
      (await db.collection("emailverifications").countDocuments({ email: EMAIL })) === 0
    );

    /* ================= 7. a used code can't be replayed ================== */
    res = await apiPost(page, "/auth/verify-code", { email: EMAIL, code: real });
    check("the used code no longer verifies", res.status === 400, `${res.status}`);

    /* ================= 8. duplicate address is caught early ============== */
    res = await apiPost(page, "/auth/request-code", { email: EMAIL, username: "Someone" });
    check(
      "an existing address is refused before an email is spent",
      res.status === 409,
      res.payload?.message || ""
    );

    res = await apiPost(page, "/auth/request-code", { email: "not-an-email", username: "X" });
    check("a malformed address is refused", res.status === 400, res.payload?.message || "");

    /* ================= 9. "Change email" returns to step 1 =============== */
    const page2 = await browser.newPage();
    page2.on("pageerror", (e) => errors.push(`p2: ${e.message}`));
    await page2.goto(`${BASE}/signup`, { waitUntil: "networkidle2" });
    const second = `otp.probe.b.${STAMP}@probe.test`;
    await fillDetails(page2, { email: second, username: `OtpProbeB${STAMP}` });
    await page2.waitForFunction(
      () => document.querySelector(".auth__title")?.textContent.includes("Confirm your email"),
      { timeout: 20000 }
    );
    await page2.evaluate(() => {
      [...document.querySelectorAll("button")]
        .find((b) => b.textContent.includes("Change email"))
        ?.click();
    });
    await sleep(500);
    check("Change email goes back to step 1", (await heading(page2)) === "Create your account");
    check(
      "it keeps what was already typed",
      await page2.evaluate(
        (mail) => document.querySelector("#signup-email")?.value === mail,
        second
      )
    );

    /* ================= 10. mobile layout ================================= */
    await page2.setViewport({ width: 390, height: 780, isMobile: true, hasTouch: true });
    await page2.click('button[type="submit"]');
    await page2.waitForFunction(
      () => document.querySelector(".auth__title")?.textContent.includes("Confirm your email"),
      { timeout: 20000 }
    );
    await sleep(400);
    const fit = await page2.evaluate(() => {
      const row = document.querySelector(".otp");
      const r = row.getBoundingClientRect();
      const box = document.querySelector(".otp__box").getBoundingClientRect();
      return {
        rowRight: Math.round(r.right),
        boxW: Math.round(box.width),
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    check("the code row fits a 390px screen", fit.rowRight <= 390 && !fit.overflow, JSON.stringify(fit));
    check("the boxes stay tappable on mobile", fit.boxW >= 40, `${fit.boxW}px`);

    check("no console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  } catch (error) {
    check("suite ran to completion", false, error.message);
    try {
      await page.screenshot({ path: "_otp-failure.png" });
    } catch {}
  } finally {
    try {
      const probes = await db
        .collection("users")
        .find({ email: /@probe\.test$/ })
        .toArray();
      const ids = probes.map((u) => u._id);
      const chats = await db.collection("chats").find({ members: { $in: ids } }).toArray();
      const chatIds = chats.map((c) => c._id);
      await db.collection("messages").deleteMany({ chatId: { $in: chatIds } });
      await db.collection("chats").deleteMany({ _id: { $in: chatIds } });
      await db.collection("users").deleteMany({ _id: { $in: ids } });
      await db.collection("emailverifications").deleteMany({ email: /@probe\.test$/ });
      console.log(`\ncleanup: removed ${ids.length} probe accounts`);
      const after = await db.collection("users").countDocuments();
      console.log(`users in db: ${after} (baseline before test: ${baseline})`);
      const leftover = await db.collection("emailverifications").countDocuments();
      console.log(`pending verifications left: ${leftover}`);
      await mongoose.disconnect();
    } catch (error) {
      console.log("CLEANUP FAILED:", error.message);
    }
    await browser.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main();
