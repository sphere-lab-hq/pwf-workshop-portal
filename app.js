import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithPopup, GoogleAuthProvider, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail, signOut, connectAuthEmulator
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, collection, getDoc, getDocs, setDoc, deleteDoc, writeBatch, query, where,
  serverTimestamp, Timestamp, Bytes, connectFirestoreEmulator
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import cfg from "./config.js";

/* ---------- Workshop facts and rubric ---------- */
const RUBRIC = [
  { id: "motivation", label: "Motivation and fit with the workshop", weight: 40, low: "Generic, or unrelated to the workshop", high: "Specific, credible reasons tied to the workshop content" },
  { id: "preparation", label: "Foundational preparation for their stage of study", weight: 30, low: "Little relevant foundation for their stage", high: "Strong foundation for their stage. Do not reward MATLAB, HYDRUS, lab access or publications" },
  { id: "plan", label: "Plan to apply or share the training", weight: 30, low: "No concrete plan", high: "Concrete, feasible plan with a clear audience or use" }
];
const LEVELS = ["Undergraduate, 100 Level", "Undergraduate, 200 Level", "Undergraduate, 300 Level",
  "Undergraduate, 400 Level (not final year)", "Undergraduate, 400 Level (final year)",
  "Undergraduate, 500 Level (not final year)", "Undergraduate, 500 Level (final year)",
  "Master's student", "PhD student", "PhD holder (Dr.)"];
const DISAGREE = 20;      // points out of 100 between reviewers that trigger a discussion flag
const MIN_FOR_ADJUST = 5; // reviews needed before a reviewer's strictness is estimated
const MAX_FILE = 25 * 1024 * 1024, CHUNK = 900 * 1024;
const STATUSES = { "": "Undecided", selected: "Selected", reserve: "Reserve list", declined: "Not selected" };
const TEMPLATES = {
  selected: { subject: "Your place at Theory to Modeling III", body: "Dear {name},\n\nWe are pleased to offer you a place at Theory to Modeling III, August 2-6, 2027, at Obafemi Awolowo University, Ile-Ife.\n\nPlease sign in to the portal and accept or decline by {deadline}:\n{link}\n\nIf we do not hear from you by then, your place will go to someone on the reserve list.\n\nThe organizing committee" },
  reserve: { subject: "Theory to Modeling III: you are on the reserve list", body: "Dear {name},\n\nThank you for applying to Theory to Modeling III. You are on our reserve list. If a place opens, we will email you an offer.\n\nThe organizing committee" },
  declined: { subject: "Your application to Theory to Modeling III", body: "Dear {name},\n\nThank you for applying to Theory to Modeling III and for the time you put into your application. We received more applications than we have places, and we are not able to offer you a place this time.\n\nWe hope you will apply to future editions.\n\nThe organizing committee" }
};

/* ---------- Small helpers ---------- */
const $ = (s) => document.querySelector(s);
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked") e[k] = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...kids.flat(9).filter((k) => k != null && k !== false));
  return e;
}
const show = (...kids) => $("#app").replaceChildren(...kids.flat(9).filter(Boolean));
function toast(msg, bad) {
  const t = h("div", { class: bad ? "bad" : "" }, msg);
  $("#toast").replaceChildren(t); setTimeout(() => t.remove(), bad ? 9000 : 4500);
}
// Runs an async action from a button, blocks double clicks and reports errors.
const act = (fn) => async (ev) => {
  ev?.preventDefault?.();
  const b = ev?.submitter || ev?.currentTarget;
  if (b?.disabled) return;
  if (b && "disabled" in b) b.disabled = true;
  try { await fn(ev); } catch (e) { console.error(e); toast(explain(e), true); }
  finally { if (b && "disabled" in b) b.disabled = false; }
};
function explain(e) {
  const m = {
    "permission-denied": "That was not allowed. The deadline may have passed, or your access may have changed.",
    "unavailable": "No connection. Check your internet and try again.",
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/email-already-in-use": "That email already has an account. Sign in instead.",
    "auth/weak-password": "Use a password of at least 6 characters.",
    "auth/network-request-failed": "No connection. Check your internet and try again.",
    "auth/popup-closed-by-user": "Sign-in was cancelled.",
    "auth/popup-blocked": "Your browser blocked the Google window. Allow pop-ups or use email and password.",
    "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again."
  };
  return m[e.code] || e.message || String(e);
}
const field = (label, control, hint) => h("div", { class: "field" },
  h("label", { for: control.id }, label), hint && h("p", { class: "hint" }, hint), control);
const select = (id, options, value, extra) => h("select", { id, name: id, ...extra },
  options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return h("option", { value: v, selected: v === value }, l); }));
const wat = (t) => t ? new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "Africa/Lagos" }).format(t.toDate ? t.toDate() : t) + " (Lagos time)" : "not set";
const toLocal = (t) => t ? new Date(t.toMillis() + 3600e3).toISOString().slice(0, 16) : "";
const fromLocal = (s) => Timestamp.fromDate(new Date(s + ":00+01:00")); // Nigeria is UTC+1 all year
const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
const newCode = () => "T3-" + [...crypto.getRandomValues(new Uint8Array(5))].map((b) => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[b % 31]).join("");
const size = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";

/* ---------- Firebase ---------- */
const configured = !cfg.firebase.apiKey.startsWith("PASTE");
let auth, db, user = null, role = "", pub = {}, appId = null;
if (configured) {
  const app = initializeApp(cfg.firebase);
  auth = getAuth(app); db = getFirestore(app);
  if (cfg.emulator) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
  }
}
const D = (...p) => doc(db, ...p);
const data = async (...p) => { const s = await getDoc(D(...p)); return s.exists() ? s.data() : null; };
const all = async (name) => (await getDocs(collection(db, name))).docs.map((d) => ({ id: d.id, ...d.data() }));
const callState = () => !pub.closesAt ? "soon" : pub.closesAt.toMillis() < Date.now() ? "closed" : pub.open ? "open" : "soon";

async function mailer(payload) {
  if (!cfg.mailerUrl) throw new Error("Email is not set up yet (mailerUrl in config.js is blank).");
  const r = await fetch(cfg.mailerUrl, { method: "POST", headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ ...payload, idToken: await user.getIdToken() }) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || "The mailer did not respond.");
  return j;
}
async function sendAll(messages, onSent) {
  let failed = [], count = 0, remaining;
  for (let i = 0; i < messages.length; i += 20) {
    const r = await mailer({ action: "send", messages: messages.slice(i, i + 20) });
    await onSent?.(r.sent); count += r.sent.length; failed.push(...r.failed); remaining = r.remaining;
  }
  toast(failed.length ? `${count} sent, ${failed.length} not sent: ${failed[0].error}. Use the same button later to send the rest.`
    : `${count} email${count === 1 ? "" : "s"} sent. ${remaining} left in today's limit.`, failed.length > 0);
  return failed;
}

import { makeExercises } from "./exercises.js";
const EX = makeExercises({ h, act, toast, field, select, show, data, D, db, auth, appId: () => appId, me: () => user.email.toLowerCase(), S: () => S, home: () => route(), back: () => staffHome("exercises") });

/* ---------- Start ---------- */
$("#contact").textContent = cfg.contactEmail; $("#contact").href = "mailto:" + cfg.contactEmail;
async function route() {
  try {
    if (!user) return home();
    if (!user.emailVerified) return verifyScreen();
    role = (await data("staff", user.email.toLowerCase()))?.role || "";
    if (role) return staffHome();
    appId = (await data("links", user.email.toLowerCase()))?.appId || null;
    return applicantHome();
  } catch (e) {
    console.error(e);
    show(h("div", { class: "card" }, h("h2", {}, "This page could not load"), h("p", {}, explain(e)), h("button", { onclick: route }, "Try again")));
  }
}
function drawAccount() {
  $("#account").replaceChildren(...(user ? [h("span", {}, user.email), h("button", { onclick: act(async () => {
    localStorage.removeItem("t3_draft_" + user.uid); await signOut(auth); }) }, "Sign out")] : []));
}
if (configured) {
  onAuthStateChanged(auth, async (u) => {
    user = u; role = ""; appId = null; drawAccount();
    try { pub = (await data("config", "public")) || {}; } catch (e) { console.error(e); }
    route();
  });
} else home();

/* ---------- Public page and sign-in ---------- */
function facts() {
  return h("dl", { class: "facts" },
    ...[["Dates", "August 2–6, 2027"], ["Place", "Obafemi Awolowo University, Ile-Ife, Nigeria (proposed host)"],
      ["For", "Priority to final-year undergraduates and master's students at Nigerian universities. Other undergraduates, PhD students and PhD holders may also apply."], ["Places", "30"],
      ["Apply by", pub.closesAt ? wat(pub.closesAt) : "To be announced"]].flatMap(([a, b]) => [h("dt", {}, a), h("dd", {}, b)]));
}
function home() {
  const s = callState();
  show(h("div", { class: "narrow" },
    h("h1", {}, "Physics of solute transport in porous media: from experiment to model"),
    h("p", {}, "A five-day workshop. You will track a tracer through soil columns, analyze your own measurements in MATLAB, and use HYDRUS-1D to test what a transport model can and cannot explain."),
    facts(),
    h("div", { class: "card" }, h("h2", {}, { open: "Apply or sign in", soon: "Applications are not open yet", closed: "Applications are closed" }[s]),
      s === "soon" && h("p", {}, "The workshop is awaiting confirmation. Dates and participant support will be posted here before the call opens."),
      configured ? signInForm(s) : h("p", { class: "note" }, "Sign-in will appear here once the portal is connected.")),
    h("h2", {}, "Who should apply"),
    h("p", {}, "Students in physics, soil science, geology, hydrology, agricultural engineering, environmental science and related fields. You do not need experience with MATLAB or HYDRUS-1D, access to a research laboratory, or publications. We encourage applications from women, students with disabilities, and students from universities with limited laboratory or computing facilities."),
    h("h2", {}, "What you will be asked"),
    h("p", {}, "You can prepare your answers before you sign in."),
    h("ul", {}, [
      "About you: full name, university, state, gender (you may prefer not to say), whether you could get similar training at your university, and how you heard about the workshop. Phone is optional. Reviewers do not see this.",
      "Your current level, field and degree program.",
      "Relevant coursework or experience (up to 1,500 characters).",
      "Why do you want to attend, and what do you hope to be able to do afterwards? (up to 2,000 characters)",
      "How will you use or share what you learn? (up to 2,000 characters)",
      "Optional: anything we should plan for so you can take part, such as access, travel or accommodation needs. Only the organizers see this, and it does not affect selection.",
      "Confirmation that you can attend all five days, and that we may use your information to select participants, run the workshop and report anonymous totals."
    ].map((q) => h("li", {}, q))),
    h("p", {}, `Applying by email? Send your answers to all of these to ${cfg.contactEmail} before the deadline.`),
    h("h2", {}, "How we select"),
    h("ul", {}, RUBRIC.map((r) => h("li", {}, `${r.label}: ${r.weight}%`))),
    h("p", {}, "At least two reviewers score each application without seeing your name, gender or university. Among similarly qualified applicants, the committee considers gender balance, geographic and institutional representation, and access to comparable training."),
  ));
}
function signInForm(s) {
  const email = h("input", { id: "email", type: "email", required: true, autocomplete: "email" });
  const pw = h("input", { id: "pw", type: "password", required: true, minlength: 6, autocomplete: "current-password" });
  return h("div", {},
    h("p", {}, h("button", { type: "button", onclick: act(() => signInWithPopup(auth, new GoogleAuthProvider())) }, "Continue with Google")),
    h("p", { class: "hint" }, "Best for Gmail addresses: no confirmation email needed. Otherwise, use your email and a password. We will email you a link to confirm your address, and it may go to spam."),
    h("form", { onsubmit: act(async (ev) => {
      if (ev.submitter?.value === "new") {
        const c = await createUserWithEmailAndPassword(auth, email.value.trim(), pw.value);
        await sendEmailVerification(c.user);
      } else await signInWithEmailAndPassword(auth, email.value.trim(), pw.value);
    }) }, field("Email", email), field("Password", pw),
      h("div", { class: "row" }, h("button", { value: "in" }, "Sign in"),
        s === "open" && h("button", { class: "alt", value: "new" }, "Create account"),
        s !== "open" && h("button", { class: "alt", value: "new" }, "Create reviewer account"),
        h("button", { type: "button", class: "alt", onclick: act(async () => {
          if (!email.value) return toast("Enter your email first.", true);
          await sendPasswordResetEmail(auth, email.value.trim()); toast("If that account exists, a reset link is on its way.");
        }) }, "Forgot password"))));
}
function verifyScreen() {
  show(h("div", { class: "card narrow" }, h("h2", {}, "Confirm your email"),
    h("p", {}, `We sent a link to ${user.email}. Open it, then come back here.`),
    h("p", { class: "note" }, h("strong", {}, "Not in your inbox? Check your spam or junk folder. "), `Look for a message from noreply@${cfg.firebase.authDomain}. If you find it there, mark it as not spam, then open the link.`),
    /@gmail\.com$/i.test(user.email) && h("p", {}, "You have a Gmail address, so you can skip this: ",
      h("button", { class: "alt sm", onclick: act(() => signInWithPopup(auth, new GoogleAuthProvider())) }, "Continue with Google")),
    h("div", { class: "row" },
      h("button", { onclick: act(async () => { await user.reload(); user = auth.currentUser; await user.getIdToken(true);
        if (!user.emailVerified) return toast("Not confirmed yet. Open the link in the email first.", true); await route(); }) }, "I have confirmed"),
      h("button", { class: "alt", onclick: act(async () => { await sendEmailVerification(user); toast("Sent again."); }) }, "Send again"))));
}

/* ---------- Applicant ---------- */
async function applicantHome() {
  const s = callState();
  if (!appId) {
    if (s === "open") return show(h("div", { class: "narrow" }, h("h1", {}, "Your application"), facts(), applicationForm({})));
    return show(h("div", { class: "card narrow" }, h("h2", {}, s === "closed" ? "Applications are closed" : "Applications are not open yet"),
      h("p", {}, `No application is linked to ${user.email}.`), h("p", {}, "If you are a reviewer, ask the organizer to add this exact email address.")));
  }
  const [a, dec, resp] = await Promise.all([data("applications", appId), data("decisions", appId).catch(() => null), data("responses", appId)]);
  if (dec?.status === "selected" && resp?.answer === "accept") return participantHome();
  const late = dec?.respondBy && dec.respondBy.toMillis() < Date.now();
  const answer = (v) => act(async () => {
    if (v === "decline" && !confirm("Decline your place? This cannot be undone.")) return;
    await setDoc(D("responses", appId), { answer: v, at: serverTimestamp() }); await route();
  });
  let status;
  if (dec?.status === "selected" && resp) status = [h("h2", {}, "You declined your place"), h("p", {}, "Thank you for telling us. We hope to see you at a future edition.")];
  else if (dec?.status === "selected") status = [h("h2", {}, "You have been offered a place"),
    late ? h("p", {}, "The time to respond has passed. Write to us if you still want to attend.")
      : [h("p", {}, "Please respond by ", h("strong", {}, wat(dec.respondBy)), "."), h("div", { class: "row" },
        h("button", { onclick: answer("accept") }, "Accept my place"), h("button", { class: "alt", onclick: answer("decline") }, "Decline"))]];
  else if (dec?.status === "reserve") status = [h("h2", {}, "You are on the reserve list"), h("p", {}, "If a place opens, we will email you an offer.")];
  else if (dec?.status === "declined") status = [h("h2", {}, "We could not offer you a place"), h("p", {}, "Thank you for applying. We received more applications than we have places, and we hope you will apply to a future edition.")];
  else status = [h("h2", {}, "Application received"), h("p", {}, "Your code is ", h("strong", {}, a.code), ". We will email you when decisions are made."),
    s === "open" && h("button", { class: "alt", onclick: act(async () => {
      const [p, n] = await Promise.all([data("applicant_private", appId), data("access_needs", appId)]);
      show(h("div", { class: "narrow" }, h("h1", {}, "Edit your application"), applicationForm({ ...a, ...p, ...n })));
    }) }, "Edit application")];
  show(h("div", { class: "card narrow" }, status));
}

// Used by applicants, and by organizers entering an application received by email.
function applicationForm(v, manual) {
  const key = "t3_draft_" + user.uid;
  if (!v.code && !manual) { try { v = JSON.parse(localStorage.getItem(key)) || v; } catch {} }
  const inp = (id, max, x) => h("input", { id, name: id, required: true, maxlength: max, value: v[id] || "", ...x });
  const area = (id, max, x) => h("textarea", { id, name: id, required: true, maxlength: max, value: v[id] || "", ...x });
  const pick = (id, opts) => select(id, [["", "Choose one"], ...opts], v[id] || "", { required: true });
  const box = (id, text, on) => h("label", { class: "check" }, h("input", { type: "checkbox", id, name: id, required: true, checked: !!on }), text);
  const f = h("form", { oninput: () => { if (!manual) localStorage.setItem(key, JSON.stringify(Object.fromEntries(new FormData(f)))); } },
    h("div", { class: "card" }, h("h2", {}, "About you"),
      h("p", { class: "hint" }, "Reviewers do not see this section."),
      field("Full name", inp("fullName", 120, { autocomplete: "name" })),
      manual && field("Email", inp("email", 200, { type: "email" })),
      h("div", { class: "two" }, field("University", inp("university", 160)), field("State where you study", inp("state", 60)),
        field("Phone or WhatsApp (optional)", inp("phone", 40, { required: false, type: "tel" })),
        field("Gender", pick("gender", ["Woman", "Man", "Another gender", "Prefer not to say"]))),
      field("Could you get similar hands-on training at your university?", pick("trainingAccess", ["No", "Some lab work, no modeling", "Some modeling, no lab work", "Yes, both"])),
      field("How did you hear about this workshop?", pick("heard", ["My department or lecturer", "Student association", "University mailing list", "Social media or WhatsApp", "Disability support office", "A friend or past participant", "Other"]))),
    h("div", { class: "card" }, h("h2", {}, "Your studies and motivation"),
      h("p", { class: "hint" }, "Reviewers score this section. Please leave out your name and university."),
      h("div", { class: "two" }, field("Current level", pick("level", LEVELS)),
        field("Field", pick("discipline", ["Physics", "Soil science", "Geology", "Hydrology", "Agricultural engineering", "Environmental science", "Other related field"]))),
      field("Degree program", inp("programme", 120), "For example, B.Sc. Physics or M.Sc. Soil Physics. PhD holders: give your most recent degree."),
      field("Relevant coursework or experience", area("coursework", 1500), "Up to 1,500 characters. MATLAB or HYDRUS experience is not needed."),
      field("Why do you want to attend, and what do you hope to be able to do afterwards?", area("motivation", 2000), "Up to 2,000 characters."),
      field("How will you use or share what you learn?", area("plan", 2000), "Up to 2,000 characters. Say what you would do, where, and with whom.")),
    h("div", { class: "card" }, h("h2", {}, "Access, travel and accommodation (optional)"),
      field("Is there anything we should plan for so you can take part?", area("needs", 1500, { required: false }),
        "Only the organizers see this. It does not affect selection, and you do not need to share a diagnosis.")),
    h("div", { class: "card" },
      box("attendAll", "If selected, I can attend all five days, August 2–6, 2027.", v.attendAll),
      box("consent", `I agree that the organizers may use this information to select participants, run the workshop and report anonymous totals. I can ask for my data to be deleted at ${cfg.contactEmail}.`, v.consent),
      h("button", {}, v.code ? "Save changes" : "Submit application")));
  f.addEventListener("submit", act(async () => {
    const d = Object.fromEntries([...new FormData(f)].map(([k, x]) => [k, typeof x === "string" ? x.trim().replace(/\r\n/g, "\n") : x]));
    const blank = [...f.querySelectorAll("[required]")].find((e) => e.type !== "checkbox" && !e.value.trim());
    if (blank) { blank.focus(); return toast("Please fill in every required answer.", true); }
    const email = (manual ? d.email : user.email).toLowerCase();
    if (manual && await data("links", email)) return toast("That email already has an application.", true);
    const id = v.code ? appId : newId(), code = v.code || newCode(), b = writeBatch(db);
    if (!v.code) b.set(D("links", email), { appId: id });
    b.set(D("applications", id), { code, level: d.level, discipline: d.discipline, programme: d.programme, coursework: d.coursework,
      motivation: d.motivation, plan: d.plan, attendAll: true, submittedAt: serverTimestamp() });
    b.set(D("applicant_private", id), { fullName: d.fullName, email, phone: d.phone || "", gender: d.gender, university: d.university,
      state: d.state, trainingAccess: d.trainingAccess, heard: d.heard, consent: true });
    b.set(D("access_needs", id), { needs: d.needs || "" });
    await b.commit();
    localStorage.removeItem(key);
    if (manual) { toast("Application added."); return staffHome("applications"); }
    if (!v.code) mailer({ action: "receipt", code }).catch((e) => console.warn("Receipt not sent:", e));
    toast(v.code ? "Changes saved." : "Application submitted."); await route(); scrollTo(0, 0);
  }));
  return f;
}

/* ---------- Participant ---------- */
async function participantHome() {
  const [mats, news] = await Promise.all([all("materials"), all("announcements")]);
  show(h("h1", {}, "Your workshop"), facts(),
    h("div", { class: "card" }, h("h2", {}, "Announcements"), newsList(news)),
    await EX.studentCard(),
    h("div", { class: "card" }, h("h2", {}, "Course materials"), materialList(mats)),
    h("p", {}, h("button", { class: "danger sm", onclick: act(async () => {
      if (!confirm("Give up your place? This cannot be undone.")) return;
      await setDoc(D("responses", appId), { answer: "decline", at: serverTimestamp() }); await route();
    }) }, "I can no longer attend")));
}
const newsList = (news, extra) => news.length ? news.sort((a, b) => (b.at?.toMillis() || 0) - (a.at?.toMillis() || 0)).map((n) =>
  h("div", { class: "item" }, h("div", {}, h("h3", {}, n.title), h("p", { class: "hint" }, wat(n.at)), h("p", { class: "answer" }, n.body)), extra?.(n))) : h("p", {}, "Nothing yet.");
const materialList = (mats, extra) => mats.length ? mats.sort((a, b) => a.section.localeCompare(b.section) || a.title.localeCompare(b.title)).map((m) =>
  h("div", { class: "item" }, h("div", {}, h("h3", {}, m.title), h("p", { class: "hint" }, m.section.replace(/^\d\. /, "") + (m.kind === "file" ? ` · ${m.fileName} · ${size(m.size)}` : " · link"))),
    h("div", { class: "row" }, m.kind === "file" ? h("button", { class: "alt sm", onclick: act(() => download(m)) }, "Download")
      : h("a", { class: "btn", href: /^https:\/\//.test(m.url) ? m.url : "#", target: "_blank", rel: "noopener" }, "Open"), extra?.(m)))) : h("p", {}, "Nothing yet.");
async function download(m) {
  const parts = [];
  for (let i = 0; i < m.chunks; i++) {
    const c = await data("materials", m.id, "chunks", String(i));
    if (!c) throw new Error("This file is incomplete. Please tell the organizers.");
    parts.push(c.b.toUint8Array());
  }
  const url = URL.createObjectURL(new Blob(parts, { type: "application/octet-stream" }));
  h("a", { href: url, download: m.fileName }).click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ---------- Staff shell ---------- */
let S = {}; // organizer data, reloaded on each tab
async function staffHome(tab) {
  const tabs = role === "organizer"
    ? { applications: ["Applications", tabApplications], mine: ["My reviews", tabMine], decisions: ["Decisions and emails", tabDecisions], news: ["Announcements", tabNews], materials: ["Materials", tabMaterials], exercises: ["Exercises", EX.tab], team: ["Reviewers", tabTeam], settings: ["Settings", tabSettings] }
    : { mine: ["My reviews", tabMine], materials: ["Materials", tabMaterials] };
  if (!tabs[tab]) tab = Object.keys(tabs)[0];
  const body = h("div", {}, h("p", {}, "Loading…"));
  show(h("nav", { class: "tabs", "aria-label": "Portal sections" }, Object.entries(tabs).map(([k, [l]]) =>
    h("button", { "aria-current": String(k === tab), onclick: () => staffHome(k) }, l))), body);
  try {
    if (role === "organizer") await loadAll();
    body.replaceChildren(...[await tabs[tab][1]()].flat(9).filter(Boolean));
  } catch (e) { console.error(e); body.replaceChildren(h("p", { class: "err" }, explain(e))); }
}
const total = (r) => RUBRIC.reduce((s, c) => s + r[c.id] * c.weight / 5, 0);
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
async function loadAll() {
  const [apps, priv, needs, asg, revs, dec, resp, staff] = await Promise.all(
    ["applications", "applicant_private", "access_needs", "assignments", "reviews", "decisions", "responses", "staff"].map(all));
  const by = (l) => Object.fromEntries(l.map((x) => [x.id, x]));
  const P = by(priv), N = by(needs), A = by(asg), C = by(dec), R = by(resp), scored = revs.filter((r) => !r.conflict);
  const grand = scored.length ? mean(scored.map(total)) : 0, shift = {};
  for (const s of new Set(scored.map((r) => r.reviewer))) {
    const t = scored.filter((r) => r.reviewer === s).map(total);
    shift[s] = t.length >= MIN_FOR_ADJUST ? grand - mean(t) : 0;
  }
  S = { staff, revs, apps: apps.map((a) => {
    const mine = revs.filter((r) => r.appId === a.id), ok = mine.filter((r) => !r.conflict), t = ok.map(total);
    return { ...a, p: P[a.id] || {}, needs: N[a.id]?.needs || "", reviewers: A[a.id]?.reviewers || [], revs: mine, n: ok.length,
      avg: t.length ? mean(t) : null, adj: t.length ? mean(ok.map((r) => total(r) + shift[r.reviewer])) : null,
      spread: t.length > 1 ? Math.max(...t) - Math.min(...t) : 0, dec: C[a.id] || {}, resp: R[a.id]?.answer || "" };
  }) };
  pub = (await data("config", "public")) || {};
}
const needed = () => pub.reviewsPerApp || 2;

/* ---------- Organizer: applications ---------- */
let identities = false, sortBy = "avg";
function tabApplications() {
  const rows = [...S.apps].sort((a, b) => sortBy === "code" ? a.code.localeCompare(b.code) : (b[sortBy] ?? -1) - (a[sortBy] ?? -1));
  const done = rows.filter((a) => a.n >= needed()).length;
  return [
    h("h1", {}, `${rows.length} application${rows.length === 1 ? "" : "s"}`),
    h("p", {}, `${done} fully reviewed (${needed()} reviews each). Scores are out of 100. "Adjusted" corrects for strict or lenient reviewers once they have ${MIN_FOR_ADJUST} reviews; it assumes assignments were random.`),
    h("div", { class: "row", style: "margin-bottom:14px" },
      h("button", { onclick: act(autoAssign) }, "Assign reviewers"),
      h("button", { class: "alt", onclick: () => show(h("div", { class: "narrow" }, h("h1", {}, "Add an application received by email"), h("p", {}, "The applicant can later sign in with this email address to see the decision."), applicationForm({}, true), h("button", { class: "alt", onclick: () => staffHome() }, "Cancel"))) }, "Add emailed application"),
      h("button", { class: "alt", onclick: exportCsv }, "Export CSV"),
      h("label", { class: "check", style: "margin:0" }, h("input", { type: "checkbox", checked: identities, onchange: (e) => { identities = e.target.checked; staffHome("applications"); } }), "Show names and tie-break details"),
      select("sort", [["avg", "Sort by average"], ["adj", "Sort by adjusted"], ["code", "Sort by code"]], sortBy, { "aria-label": "Sort", onchange: (e) => { sortBy = e.target.value; staffHome("applications"); } })),
    h("div", { class: "scroll card" }, h("table", {}, h("thead", {}, h("tr", {}, ["Code", identities && "Applicant", "Level", "Field"].filter(Boolean).map((x) => h("th", {}, x)),
      ["Reviews", "Average", "Adjusted"].map((x) => h("th", { class: "n" }, x)), h("th", {}, "Decision"), h("th", {}, "Reply"))),
      h("tbody", {}, rows.map((a) => h("tr", {},
        h("td", {}, h("button", { class: "alt sm", onclick: () => detail(a) }, a.code)),
        identities && h("td", {}, h("strong", {}, a.p.fullName), h("br"), `${a.p.gender} · ${a.p.university}, ${a.p.state}`, h("br"), `Similar training: ${a.p.trainingAccess}`),
        h("td", {}, a.level), h("td", {}, a.discipline),
        h("td", { class: "n" }, `${a.n}/${needed()}`),
        h("td", { class: "n" }, a.avg == null ? "–" : a.avg.toFixed(0), a.spread >= DISAGREE && h("div", { class: "warn" }, `Differ by ${a.spread.toFixed(0)}`)),
        h("td", { class: "n" }, a.adj == null ? "–" : a.adj.toFixed(0)),
        h("td", {}, decisionPicker(a)), h("td", {}, a.resp ? { accept: "Accepted", decline: "Declined" }[a.resp] : a.dec.released && a.dec.status === "selected" ? (a.dec.respondBy.toMillis() < Date.now() ? "No reply, expired" : "Waiting") : "")))))),
    funnel()];
}
function decisionPicker(a) {
  const s = select("dec_" + a.id, Object.entries(STATUSES), a.dec.status || "", { "aria-label": "Decision for " + a.code });
  s.addEventListener("change", act(async () => {
    const back = () => { s.value = a.dec.status || ""; };
    if (a.dec.released && !confirm(`${a.code} has already been told "${STATUSES[a.dec.status]}". Change it? The new decision stays hidden until you send it.`)) return back();
    try {
      if (s.value) await setDoc(D("decisions", a.id), { status: s.value, released: false });
      else await deleteDoc(D("decisions", a.id));
    } catch (e) { back(); throw e; }
    a.dec = s.value ? { status: s.value, released: false } : {};
    toast(`${a.code}: ${STATUSES[s.value]}. Not sent yet.`); $("#reach")?.replaceWith(funnel());
  }));
  return [s, a.dec.released && h("div", { class: "hint" }, "Sent")];
}
function funnel() {
  const stages = { Applied: S.apps, Selected: S.apps.filter((a) => a.dec.status === "selected"), Accepted: S.apps.filter((a) => a.dec.status === "selected" && a.resp === "accept") };
  const table = (title, key) => { const vals = [...new Set(S.apps.map(key))].sort();
    return h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, title), Object.keys(stages).map((s) => h("th", { class: "n" }, s)))),
      h("tbody", {}, vals.map((v) => h("tr", {}, h("td", {}, v), Object.values(stages).map((l) => h("td", { class: "n" }, String(l.filter((a) => key(a) === v).length)))))))); };
  return S.apps.length > 0 && h("div", { class: "card", id: "reach" }, h("h2", {}, "Reach"), h("div", { class: "two reach" },
    table("Level", (a) => a.level), table("Gender", (a) => a.p.gender || "?"), table("University", (a) => a.p.university || "?"), table("Heard through", (a) => a.p.heard || "?"), table("State", (a) => a.p.state || "?")));
}
async function autoAssign() {
  const people = S.staff.filter((s) => s.reviews !== false).map((s) => s.id);
  if (people.length < needed()) return toast(`Add at least ${needed()} reviewers first.`, true);
  const load = Object.fromEntries(people.map((p) => [p, S.apps.filter((a) => a.reviewers.includes(p)).length]));
  const b = writeBatch(db); let n = 0, short = 0;
  for (const a of [...S.apps].sort(() => Math.random() - 0.5)) {
    const conflicted = a.revs.filter((r) => r.conflict).map((r) => r.reviewer);
    const list = a.reviewers.filter((r) => people.includes(r) || a.revs.some((v) => v.reviewer === r));
    while (list.filter((r) => !conflicted.includes(r)).length < needed()) {
      const free = people.filter((p) => !list.includes(p)).map((p) => [load[p] + Math.random() * 0.5, p]).sort((x, y) => x[0] - y[0]);
      if (!free.length) { short++; break; }
      list.push(free[0][1]); load[free[0][1]]++;
    }
    if (list.join() !== a.reviewers.join()) { b.set(D("assignments", a.id), { reviewers: list }); n++; }
  }
  await b.commit();
  toast(short ? `${short} application(s) still need another reviewer because of conflicts.` : n ? `Assigned reviewers to ${n} application(s).` : "Everything is already assigned.", short > 0);
  await staffHome("applications");
}
const answers = (a) => h("div", { class: "card" }, h("h2", {}, a.code), h("p", { class: "hint" }, `${a.level} · ${a.discipline} · ${a.programme}`),
  h("h3", {}, "Relevant coursework or experience"), h("p", { class: "answer" }, a.coursework),
  h("h3", {}, "Motivation"), h("p", { class: "answer" }, a.motivation), h("h3", {}, "How they will use or share the training"), h("p", { class: "answer" }, a.plan));
function detail(a) {
  const boxes = S.staff.map((s) => h("label", { class: "check" }, h("input", { type: "checkbox", value: s.id, checked: a.reviewers.includes(s.id) }), s.name || s.id));
  show(h("p", {}, h("button", { class: "alt sm", onclick: () => staffHome("applications") }, "Back to applications")), answers(a),
    h("div", { class: "card" }, h("h2", {}, "Reviews"), a.revs.length ? a.revs.map((r) => h("div", { class: "item" }, h("div", {}, h("h3", {}, S.staff.find((s) => s.id === r.reviewer)?.name || r.reviewer),
      h("p", {}, r.conflict ? "Declared a conflict of interest" : `${total(r)} out of 100 (motivation ${r.motivation}, preparation ${r.preparation}, plan ${r.plan}; each out of 5)`), r.comment && h("p", { class: "answer" }, r.comment)))) : h("p", {}, "None yet.")),
    h("div", { class: "card" }, h("h2", {}, "Assigned reviewers"), boxes, h("button", { onclick: act(async () => {
      a.reviewers = boxes.map((b) => b.firstChild).filter((i) => i.checked).map((i) => i.value);
      await setDoc(D("assignments", a.id), { reviewers: a.reviewers }); toast("Saved.");
    }) }, "Save reviewers")),
    h("details", { class: "card" }, h("summary", {}, "Identity, contact and access needs (organizers only)"),
      h("dl", { class: "facts", style: "margin-top:12px" }, [["Name", a.p.fullName], ["Email", a.p.email], ["Phone", a.p.phone || "–"], ["Gender", a.p.gender], ["University", `${a.p.university}, ${a.p.state}`], ["Similar training", a.p.trainingAccess], ["Heard through", a.p.heard], ["Access, travel, accommodation", a.needs || "None given"]]
        .flatMap(([k, v]) => [h("dt", {}, k), h("dd", { class: "answer" }, v || "–")])),
      h("button", { class: "danger sm", onclick: act(async () => {
        if (!confirm(`Permanently delete ${a.code} and all its data?`)) return;
        await EX.forget(a.id);
        const b = writeBatch(db);
        if (a.p.email) b.delete(D("links", a.p.email));
        for (const c of ["applications", "applicant_private", "access_needs", "assignments", "decisions", "responses"]) b.delete(D(c, a.id));
        a.revs.forEach((r) => b.delete(D("reviews", r.id)));
        await b.commit(); toast("Deleted."); await staffHome("applications");
      }) }, "Delete this application")));
  scrollTo(0, 0);
}
function exportCsv() {
  const cell = (v) => { v = String(v ?? ""); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  const head = ["code", "name", "email", "phone", "gender", "university", "state", "similar_training", "heard", "level", "field", "programme", "reviews", "average", "adjusted", "spread", "decision", "sent", "reply"];
  const rows = S.apps.map((a) => [a.code, a.p.fullName, a.p.email, a.p.phone, a.p.gender, a.p.university, a.p.state, a.p.trainingAccess, a.p.heard, a.level, a.discipline, a.programme, a.n, a.avg?.toFixed(1), a.adj?.toFixed(1), a.spread.toFixed(1), STATUSES[a.dec.status || ""], a.dec.released ? "yes" : "no", a.resp]);
  const url = URL.createObjectURL(new Blob(["\ufeff" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
  h("a", { href: url, download: "applications.csv" }).click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ---------- Reviewing ---------- */
async function tabMine() {
  const me = user.email.toLowerCase();
  const [asg, rv] = await Promise.all([getDocs(query(collection(db, "assignments"), where("reviewers", "array-contains", me))), getDocs(query(collection(db, "reviews"), where("reviewer", "==", me)))]);
  const mine = Object.fromEntries(rv.docs.map((d) => [d.data().appId, d.data()]));
  const apps = (await Promise.all(asg.docs.map(async (d) => { const a = await data("applications", d.id); return a && { id: d.id, ...a }; }))).filter(Boolean).sort((a, b) => !!mine[a.id] - !!mine[b.id] || a.code.localeCompare(b.code));
  return [h("h1", {}, "My reviews"), h("p", {}, apps.length ? `${apps.filter((a) => mine[a.id]).length} of ${apps.length} done. Other reviewers' scores are hidden so that each review is independent.` : "Nothing is assigned to you yet."),
    apps.length > 0 && h("div", { class: "card" }, apps.map((a) => h("div", { class: "item" }, h("div", {}, h("h3", {}, a.code), h("p", { class: "hint" }, `${a.level} · ${a.discipline}`)),
      h("div", { class: "row" }, mine[a.id] && h("span", {}, mine[a.id].conflict ? "Conflict declared" : `${total(mine[a.id])} / 100`), h("button", { class: mine[a.id] ? "alt sm" : "sm", onclick: () => reviewForm(a, mine[a.id]) }, mine[a.id] ? "Edit" : "Review")))))];
}
function reviewForm(a, r) {
  const conflict = h("input", { type: "checkbox", checked: !!r?.conflict, onchange: () => sync() });
  const scales = RUBRIC.map((c) => h("fieldset", { class: "field" }, h("legend", {}, `${c.label} (${c.weight}%)`), h("p", { class: "hint" }, `1: ${c.low}. 5: ${c.high}.`),
    h("div", { class: "scale" }, [1, 2, 3, 4, 5].map((n) => h("label", {}, h("input", { type: "radio", name: c.id, value: n, required: true, checked: r?.[c.id] === n }), String(n))))));
  const comment = h("textarea", { id: "comment", maxlength: 2000, value: r?.comment || "" });
  const sync = () => scales.forEach((s) => { s.disabled = conflict.checked; s.style.opacity = conflict.checked ? .5 : 1; });
  sync();
  const f = h("form", { class: "card" }, h("h2", {}, "Your scores"), h("label", { class: "check" }, conflict, "I have a conflict of interest (for example, I recognize or supervise this applicant)"), scales,
    field("Comments for the committee (optional)", comment), h("button", {}, "Save review"));
  f.addEventListener("submit", act(async () => {
    const me = user.email.toLowerCase(), fd = new FormData(f), out = { appId: a.id, reviewer: me, conflict: conflict.checked, comment: comment.value.trim(), at: serverTimestamp() };
    if (!conflict.checked) RUBRIC.forEach((c) => { out[c.id] = Number(fd.get(c.id)); });
    await setDoc(D("reviews", a.id + "_" + me), out); toast("Review saved."); await staffHome("mine"); scrollTo(0, 0);
  }));
  show(h("div", { class: "narrow" }, h("p", {}, h("button", { class: "alt sm", onclick: () => staffHome("mine") }, "Back to my reviews")), answers(a), f)); scrollTo(0, 0);
}

/* ---------- Organizer: decisions and emails ---------- */
async function tabDecisions() {
  const saved = (await data("config", "templates")) || {};
  const days = h("input", { id: "days", type: "number", min: 1, max: 60, value: 7, style: "width:90px" });
  const undecided = S.apps.filter((a) => !a.dec.status).length;
  const expired = S.apps.filter((a) => a.dec.status === "selected" && a.dec.released && !a.resp && a.dec.respondBy.toMillis() < Date.now()).length;
  const confirmed = S.apps.filter((a) => a.dec.status === "selected" && a.resp === "accept").length;
  return [h("h1", {}, "Decisions and emails"),
    h("p", {}, "Applicants see nothing until you press Send. Each person is told once, so pressing the button again only reaches people who have not been emailed."),
    h("p", { class: "note" }, `${confirmed} confirmed. ${undecided} undecided. ${expired} offer(s) expired without a reply.`),
    field("Days to accept an offer", days),
    ["selected", "reserve", "declined"].map((st) => {
      const t = saved[st] || TEMPLATES[st], group = S.apps.filter((a) => a.dec.status === st), todo = group.filter((a) => !a.dec.emailedAt);
      const subj = h("input", { id: "s_" + st, value: t.subject, maxlength: 200 }), body = h("textarea", { id: "b_" + st, value: t.body, style: "min-height:210px" });
      return h("div", { class: "card" }, h("h2", {}, `${STATUSES[st]}: ${group.length}`), h("p", {}, todo.length ? `${todo.length} not told yet.` : group.length ? "Everyone has been emailed." : "Nobody in this group."),
        h("details", { class: "field" }, h("summary", {}, "Edit the message"), h("p", { class: "hint", style: "margin-top:10px" }, "{name}, {deadline} and {link} are filled in for each person."), field("Subject", subj), field("Message", body),
          h("button", { class: "alt sm", onclick: act(async () => { await setDoc(D("config", "templates"), { [st]: { subject: subj.value, body: body.value } }, { merge: true }); toast("Message saved."); }) }, "Save message")),
        h("button", { disabled: !todo.length, onclick: act(async () => {
          if (!cfg.mailerUrl) return toast("Set up the mailer first (SETUP.md, step 5). Nothing was sent.", true);
          const n = Number(days.value);
          if (st === "selected" && !(n >= 1)) return toast("Enter the number of days to accept.", true);
          if (!confirm(`Tell ${todo.length} applicant(s) "${STATUSES[st]}" now? They will get this email:\n\n${subj.value}\n\n${body.value.slice(0, 600)}`)) return;
          // End of day in Lagos, n days from now.
          const end = Timestamp.fromDate(new Date(new Date(Date.now() + 3600e3 + n * 864e5).toISOString().slice(0, 10) + "T23:59:00+01:00"));
          const b = writeBatch(db);
          todo.forEach((a) => { if (!a.dec.released) { a.dec = { status: st, released: true, releaseId: newId().slice(0, 8), ...(st === "selected" ? { respondBy: end } : {}) }; b.set(D("decisions", a.id), a.dec); } });
          await b.commit();
          const fill = (s, a) => s.replaceAll("{name}", a.p.fullName).replaceAll("{deadline}", wat(a.dec.respondBy)).replaceAll("{link}", location.origin + location.pathname);
          const keyOf = (a) => a.id + "_" + a.dec.releaseId;
          try {
            await sendAll(todo.map((a) => ({ key: keyOf(a), to: a.p.email, subject: fill(subj.value, a), body: fill(body.value, a) })), async (sent) => {
              const c = writeBatch(db); todo.filter((a) => sent.includes(keyOf(a))).forEach((a) => c.set(D("decisions", a.id), { emailedAt: serverTimestamp() }, { merge: true })); await c.commit();
            });
          } finally { await staffHome("decisions"); }
        }) }, `Send to ${todo.length} applicant${todo.length === 1 ? "" : "s"}`));
    })];
}

/* ---------- Organizer: announcements, materials, reviewers, settings ---------- */
async function tabNews() {
  const news = await all("announcements"), people = S.apps.filter((a) => a.dec.status === "selected" && a.dec.released && a.resp === "accept");
  const title = h("input", { id: "nt", required: true, maxlength: 150 }), body = h("textarea", { id: "nb", required: true, maxlength: 5000 }), mail = h("input", { type: "checkbox", checked: !!cfg.mailerUrl, disabled: !cfg.mailerUrl });
  const email = (n, id) => sendAll(people.map((a) => ({ key: "news_" + id + "_" + a.id, to: a.p.email, subject: "Theory to Modeling III: " + n.title, body: `Dear ${a.p.fullName},\n\n${n.body}\n\nMaterials and announcements: ${location.origin + location.pathname}` })));
  return [h("h1", {}, "Announcements"), h("p", {}, `Goes to the ${people.length} student(s) who accepted a place.`),
    h("form", { class: "card", onsubmit: act(async () => {
      const id = newId(), n = { title: title.value.trim(), body: body.value.trim() };
      if (mail.checked && !confirm(`Post this and email ${people.length} student(s)?`)) return;
      await setDoc(D("announcements", id), { ...n, at: serverTimestamp() });
      try { if (mail.checked && people.length) await email(n, id); else toast("Posted."); } finally { await staffHome("news"); }
    }) }, field("Title", title), field("Message", body), h("label", { class: "check" }, mail, cfg.mailerUrl ? "Also send by email" : "Also send by email (mailer not set up)"), h("button", {}, "Post announcement")),
    h("div", { class: "card" }, newsList(news, (n) => h("div", { class: "row" },
      cfg.mailerUrl && h("button", { class: "alt sm", onclick: act(() => email(n, n.id)) }, "Email anyone missed"),
      h("button", { class: "danger sm", onclick: act(async () => { if (confirm("Delete this announcement?")) { await deleteDoc(D("announcements", n.id)); await staffHome("news"); } }) }, "Delete"))))];
}
async function tabMaterials() {
  const mats = await all("materials");
  if (role !== "organizer") return [h("h1", {}, "Materials"), h("div", { class: "card" }, materialList(mats))];
  const title = h("input", { id: "mt", required: true, maxlength: 150 }), section = select("ms", ["Before the workshop", "Day 1", "Day 2", "Day 3", "Day 4", "Day 5", "Follow-up clinic"].map((x, i) => [`${i}. ${x}`, x]));
  const file = h("input", { id: "mf", type: "file" }), url = h("input", { id: "mu", type: "url", placeholder: "https://", pattern: "https://.*" }), prog = h("span", { role: "status" });
  return [h("h1", {}, "Materials"), h("p", {}, "Students can download these after they accept a place. Reviewers and organizers can see them too."),
    h("form", { class: "card", onsubmit: act(async () => {
      const f = file.files[0], id = newId(), base = { title: title.value.trim(), section: section.value, at: serverTimestamp() };
      if (!f === !url.value) return toast("Choose a file or paste a link, not both.", true);
      if (f && f.size > MAX_FILE) return toast(`That file is ${size(f.size)}. The limit is 25 MB; share a Google Drive link instead.`, true);
      if (f && !f.size) return toast("That file is empty.", true);
      if (f) {
        const n = Math.ceil(f.size / CHUNK);
        for (let i = 0; i < n; i++) { prog.textContent = `Uploading ${Math.round(i / n * 100)}%`;
          await setDoc(D("materials", id, "chunks", String(i)), { b: Bytes.fromUint8Array(new Uint8Array(await f.slice(i * CHUNK, (i + 1) * CHUNK).arrayBuffer())) }); }
        await setDoc(D("materials", id), { ...base, kind: "file", fileName: f.name, size: f.size, chunks: n });
      } else await setDoc(D("materials", id), { ...base, kind: "link", url: url.value });
      toast("Added."); await staffHome("materials");
    }) }, h("div", { class: "two" }, field("Title", title), field("Section", section)), field("File (up to 25 MB)", file), field("Or a link", url, "For videos and large files. A Google Drive link is only as private as its sharing setting."), h("div", { class: "row" }, h("button", {}, "Add material"), prog)),
    h("div", { class: "card" }, materialList(mats, (m) => h("button", { class: "danger sm", onclick: act(async () => {
      if (!confirm(`Delete "${m.title}"?`)) return;
      for (let i = 0; i < (m.chunks || 0); i++) await deleteDoc(D("materials", m.id, "chunks", String(i)));
      await deleteDoc(D("materials", m.id)); await staffHome("materials");
    }) }, "Delete")))];
}
function tabTeam() {
  const name = h("input", { id: "tn", required: true, maxlength: 100 }), email = h("input", { id: "te", type: "email", required: true }), r = select("tr", [["reviewer", "Reviewer"], ["organizer", "Organizer (full access)"]]);
  const counts = (s) => { const a = S.apps.filter((x) => x.reviewers.includes(s.id)); return `${a.filter((x) => x.revs.some((v) => v.reviewer === s.id)).length} of ${a.length} reviews done`; };
  return [h("h1", {}, "Reviewers and organizers"), h("p", {}, "Add as many as you like. They sign in with this exact email address. Reviewers see only the applications assigned to them, without names. Organizers see everything."),
    h("form", { class: "card", onsubmit: act(async () => { await setDoc(D("staff", email.value.trim().toLowerCase()), { name: name.value.trim(), role: r.value }, { merge: true }); toast("Added. Now send them the portal link."); await staffHome("team"); }) },
      h("div", { class: "two" }, field("Name", name), field("Email", email), field("Role", r)), h("button", {}, "Add person")),
    h("div", { class: "card" }, S.staff.map((s) => h("div", { class: "item" }, h("div", {}, h("h3", {}, s.name || s.id), h("p", { class: "hint" }, `${s.id} · ${s.role} · ${counts(s)}`)),
      h("div", { class: "row" }, h("label", { class: "check", style: "margin:0" }, h("input", { type: "checkbox", checked: s.reviews !== false, onchange: act(async (e) => { const on = e.target.checked; await setDoc(D("staff", s.id), { reviews: on, role: s.role }, { merge: true }); s.reviews = on; }) }), "Gets reviews"),
        s.id !== user.email.toLowerCase() && h("button", { class: "danger sm", onclick: act(async () => { if (confirm(`Remove ${s.name || s.id}? They lose access now; their scores are kept.`)) { await deleteDoc(D("staff", s.id)); await staffHome("team"); } }) }, "Remove")))))];
}
function tabSettings() {
  const open = h("input", { type: "checkbox", checked: !!pub.open }), closes = h("input", { id: "closes", type: "datetime-local", required: true, value: toLocal(pub.closesAt) }), per = h("input", { id: "per", type: "number", min: 1, max: 10, required: true, value: needed() });
  return [h("h1", {}, "Settings"), h("form", { class: "card narrow", onsubmit: act(async () => {
    await setDoc(D("config", "public"), { open: open.checked, closesAt: fromLocal(closes.value), reviewsPerApp: Number(per.value) }); pub = await data("config", "public"); toast(`Saved. Applications are ${{ open: "open", soon: "not open", closed: "closed" }[callState()]}.`);
  }) }, h("label", { class: "check field" }, open, "Accept applications"), field("Deadline, Lagos time", closes, "Lagos is 6 hours ahead of Nashville in summer and 7 in winter."), field("Reviews needed per application", per), h("button", {}, "Save settings"))];
}
