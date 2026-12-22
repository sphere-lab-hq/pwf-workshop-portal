// Daily exercises: writing, answering, blind scoring and results. No questions or answers are kept in this file.
import { collection, query, where, getDocs, setDoc, deleteDoc, writeBatch, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const STATES = { draft: "Draft", open: "Open", closed: "Closed", shared: "Answers shared" };
const AUDIENCE = [["all", "Everyone"], ["1", "Group 1"], ["2", "Group 2"]];
const WHEN = [["before", "Before class"], ["after", "After class"]];
const CURVE = [["L", "Column length (cm)", 20], ["flux", "Water flux (cm/min)", .1], ["theta", "Water content", .4], ["pulse", "Injection time (min)", 15],
  ["measured", "Dispersivity of the measured curve (cm)", 1.6], ["model", "Dispersivity of the model curve (cm)", .5], ["end", "Last time shown (min)", 180], ["every", "Minutes between samples", 10]];
const letter = (i) => "ABCDEFGH"[i];
const rid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);
const mean = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;

/* ---------- Breakthrough curve: advection-dispersion, flux concentration, pulse input ---------- */
function expErfc(x, z) { // exp(x) * erfc(z), combined so that large x does not overflow
  const a = Math.abs(z), k = 1 / (1 + a / 2);
  const p = k * Math.exp(x - a * a - 1.26551223 + k * (1.00002368 + k * (.37409196 + k * (.09678418 + k * (-.18628806 + k * (.27886807 + k * (-1.13520398 + k * (1.48851587 + k * (-.82215223 + k * .17087277)))))))));
  return z >= 0 ? p : 2 * Math.exp(x) - p;
}
export function breakthrough(t, v, lambda, L, pulse) {
  const step = (s) => { if (s <= 0) return 0; const w = 2 * Math.sqrt(lambda * v * s); return (expErfc(0, (L - v * s) / w) + expErfc(L / lambda, (L + v * s) / w)) / 2; };
  return step(t) - step(t - pulse);
}
export function makeCurve(p) {
  if (CURVE.some(([k]) => !(p[k] > 0)) || p.theta >= 1 || p.end / p.every > 200) throw new Error("Check the figure values. Each must be above zero, and water content must be below 1.");
  const v = p.flux / p.theta, r = (x) => Math.round(x * 1000) / 1000, lx = [], ly = [], px = [], py = [];
  for (let i = 0; i <= 90; i++) { const t = p.end * i / 90; lx.push(r(t)); ly.push(r(breakthrough(t, v, p.model, p.L, p.pulse))); }
  for (let t = 0; t <= p.end; t += p.every) { px.push(r(t)); py.push(r(breakthrough(t, v, p.measured, p.L, p.pulse))); }
  return { lx, ly, px, py, my: px.map((t) => r(breakthrough(t, v, p.model, p.L, p.pulse))) };
}
function curveSvg(f) {
  const N = (a) => a.map(Number), lx = N(f.lx), ly = N(f.ly), px = N(f.px), py = N(f.py), W = 700, H = 460, l = 92, b = 380, w = 584, hh = 350;
  const xm = Math.max(...lx), ym = Math.ceil(Math.max(...ly, ...py) * 1.1 / .05) * .05, X = (x) => (l + x / xm * w).toFixed(1), Y = (y) => (b - y / ym * hh).toFixed(1);
  const sx = [5, 10, 20, 25, 50, 100, 200, 500, 1000].find((s) => xm / s <= 6) || xm / 5, sy = ym > .25 ? .1 : .05; let g = "";
  for (let x = 0; x <= xm + 1e-6; x += sx) g += `<path d="M${X(x)} ${b}V${b - hh}" stroke="#e2e8f0"/><text x="${X(x)}" y="${b + 28}" text-anchor="middle">${x}</text>`;
  for (let y = 0; y <= ym + 1e-6; y += sy) g += `<path d="M${l} ${Y(y)}h${w}" stroke="#e2e8f0"/><text x="${l - 8}" y="${+Y(y) + 8}" text-anchor="end">${y.toFixed(2)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="sans-serif" font-size="24" fill="#0f172a"><rect width="${W}" height="${H}" fill="#fff"/>${g}` +
    `<path d="M${l} ${b - hh}V${b}h${w}" fill="none" stroke="#0f172a"/><polyline fill="none" stroke="#394f2a" stroke-width="3" points="${lx.map((x, i) => X(x) + "," + Y(ly[i])).join(" ")}"/>` +
    px.map((x, i) => `<circle cx="${X(x)}" cy="${Y(py[i])}" r="6" fill="#b3541e"/>`).join("") +
    `<path d="M510 50h34" stroke="#394f2a" stroke-width="3"/><text x="556" y="58">Model</text><circle cx="527" cy="84" r="6" fill="#b3541e"/><text x="556" y="92">Measured</text>` +
    `<text x="${l + w / 2}" y="446" text-anchor="middle">Time since injection started (min)</text><text transform="translate(24 ${b - hh / 2}) rotate(-90)" text-anchor="middle">Relative concentration, C/C0</text></svg>`;
}

export function makeExercises(c) {
  const { h, act, toast, field, select, show, data, D, db, auth, home } = c;
  const list = async (...p) => (await getDocs(collection(db, ...p))).docs.map((d) => ({ id: d.id, ...d.data() }));
  const byDay = (a, b) => a.day - b.day || (a.when === "before" ? 0 : 1) - (b.when === "before" ? 0 : 1) || a.title.localeCompare(b.title) || a.audience.localeCompare(b.audience);
  const clearDrafts = () => Object.keys(localStorage).filter((k) => k.startsWith("t3_ex_")).forEach((k) => localStorage.removeItem(k));
  if (auth) onAuthStateChanged(auth, (u) => { if (!u) clearDrafts(); });
  const top = (...k) => { show(h("div", { class: "narrow" }, ...k)); scrollTo(0, 0); };
  const backTo = (label, fn) => h("p", {}, h("button", { type: "button", class: "alt sm", onclick: fn }, label));

  function figure(f) {
    if (!f) return null;
    if (f.image) return /^data:image\/(png|jpeg);base64,/.test(f.image) && h("img", { src: f.image, alt: f.alt || "Figure for this exercise", style: "max-width:100%;margin-bottom:14px" });
    return h("div", { class: "field" }, h("img", { src: "data:image/svg+xml," + encodeURIComponent(curveSvg(f)), alt: "Breakthrough curve. Points show measured concentrations and the line shows the model. The values are in the table below.", style: "width:100%;max-width:560px" }),
      h("details", {}, h("summary", {}, "Show the values as a table"), h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, ["Time (min)", "Measured C/C0", "Model C/C0"].map((x) => h("th", { class: "n" }, x)))),
        h("tbody", {}, f.px.map((t, i) => h("tr", {}, [t, f.py[i].toFixed(2), f.my[i].toFixed(2)].map((x) => h("td", { class: "n" }, String(x))))))))));
  }
  // One question, as an input or (with an answer key) as a marked result.
  function question(q, i, val, key) {
    const label = h("legend", { class: "answer" }, `${i + 1}. ${q.text}`);
    if (key) return h("div", { class: "field" }, h("h3", { class: "answer" }, `${i + 1}. ${q.text}`),
      h("p", { class: "answer" }, h("strong", {}, "Your answer: "), q.type === "choice" ? (val ? `${letter(+val)}. ${q.options[+val]}` : "None") : val || "None"),
      h("p", { class: "answer note" }, h("strong", {}, "Answer: "), q.type === "choice" ? `${letter(key.correct)}. ${q.options[key.correct]}. ` : "", key.note || ""));
    return h("fieldset", { class: "field" }, label, q.type === "choice"
      ? [...q.options.map((o, n) => h("label", { class: "check" }, h("input", { type: "radio", name: q.id, value: n, checked: val === String(n) }), `${letter(n)}. ${o}`)),
        h("label", { class: "check" }, h("input", { type: "radio", name: q.id, value: "", checked: !val }), "I don't know yet")]
      : h("textarea", { name: q.id, maxlength: 3000, "aria-label": q.text, value: val || "" }));
  }

  /* ---------- Student ---------- */
  async function studentCard() {
    const id = c.appId(), g = (await data("groups", id))?.g, found = [];
    for (const s of ["open", "shared"]) for (const a of ["all", g].filter(Boolean))
      found.push(...(await getDocs(query(collection(db, "exercises"), where("state", "==", s), where("audience", "==", a)))).docs.map((d) => ({ id: d.id, ...d.data() })));
    const mine = Object.fromEntries(await Promise.all(found.map(async (e) => [e.id, await data("exercises", e.id, "answers", id)])));
    return h("div", { class: "card" }, h("h2", {}, "Exercises"), found.length ? found.sort(byDay).map((e) => h("div", { class: "item" },
      h("div", {}, h("h3", {}, e.title), h("p", { class: "hint" }, `${e.questions.length} questions` + (mine[e.id] ? " · Submitted" : ""))),
      e.state === "shared" ? h("button", { class: "alt sm", onclick: act(() => answersView(e, mine[e.id])) }, "See answers")
        : !mine[e.id] && h("button", { class: "sm", onclick: () => take(e) }, "Start"))) : h("p", {}, "No exercise is open right now."));
  }
  function take(e, preview) {
    const store = "t3_ex_" + (preview ? "x" : c.appId() + "_" + e.id); let old = {};
    if (!preview) try { old = JSON.parse(localStorage.getItem(store)) || {}; } catch {}
    const read = () => Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, String(v).trim()]));
    const f = h("form", { class: "card", oninput: () => { if (!preview) localStorage.setItem(store, JSON.stringify(read())); } }, h("h2", {}, e.title),
      e.intro && h("p", { class: "answer" }, e.intro), figure(e.figure), e.questions.map((q, i) => question(q, i, old[q.id])), h("button", { disabled: !!preview }, "Submit answers"));
    f.addEventListener("submit", act(async () => {
      const a = read(), blank = e.questions.filter((q) => !a[q.id]).length;
      if (!confirm((blank ? `${blank} question(s) have no answer. ` : "") + "Submit now? You cannot change your answers afterwards.")) return;
      await setDoc(D("exercises", e.id, "answers", c.appId()), { a, at: serverTimestamp() });
      localStorage.removeItem(store); toast("Answers submitted."); await home(); scrollTo(0, 0);
    }));
    top(backTo(preview ? "Back to exercises" : "Back without submitting", preview || home), preview && h("p", { class: "note" }, "Preview: this is what students see."), f);
  }
  async function answersView(e, mine) {
    const keys = (await data("exercise_keys", e.id))?.k || {};
    top(backTo("Back", home), h("div", { class: "card" }, h("h2", {}, e.title), e.intro && h("p", { class: "answer" }, e.intro), figure(e.figure),
      e.questions.map((q, i) => question(q, i, mine?.a[q.id], keys[q.id] || {}))));
  }

  /* ---------- Organizer: list ---------- */
  const back = () => c.back();
  const confirmed = () => c.S().apps.filter((a) => a.dec.status === "selected" && a.dec.released && a.resp === "accept");
  async function ensureGroups() { // Random and balanced. Students keep their group once they have one.
    const have = await list("groups"), n = { 1: 0, 2: 0 }; have.forEach((x) => n[x.g]++);
    const todo = confirmed().filter((a) => !have.some((x) => x.id === a.id)).map((a) => [Math.random(), a.id]).sort((x, y) => x[0] - y[0]);
    if (!todo.length) return;
    const b = writeBatch(db);
    todo.forEach(([, id]) => { const g = n[1] === n[2] ? (Math.random() < .5 ? "1" : "2") : n[1] < n[2] ? "1" : "2"; n[g]++; b.set(D("groups", id), { g }); });
    await b.commit();
  }
  async function tab() {
    await ensureGroups();
    const ex = (await list("exercises")).sort(byDay), counts = Object.fromEntries(await Promise.all(ex.map(async (e) => [e.id, (await list("exercises", e.id, "answers")).length])));
    const setState = (e) => { const s = select("st_" + e.id, Object.entries(STATES), e.state, { "aria-label": "Status of " + e.title, onchange: act(async () => {
      const warn = s.value === "shared" ? (e.pool ? "This exercise is used again on another day. Sharing the answers now would spoil it. Share anyway?" : "Show the answers to students now?") : "";
      if (warn && !confirm(warn)) { s.value = e.state; return; }
      try { await setDoc(D("exercises", e.id), { state: s.value }, { merge: true }); e.state = s.value; toast(`${e.title}: ${STATES[e.state]}.`); } catch (x) { s.value = e.state; throw x; }
    }) }); return s; };
    return [h("h1", {}, "Exercises"), h("p", {}, "Students who accepted a place see an exercise only while it is open. They see answers only after you choose \"Answers shared\"."),
      h("div", { class: "row", style: "margin-bottom:14px" }, h("button", { onclick: () => edit() }, "New exercise"), h("button", { class: "alt", onclick: importer }, "Import questions"),
        ex.length > 0 && h("button", { class: "alt", onclick: act(() => exportCsv(ex)) }, "Export results (CSV)")),
      [...new Set(ex.map((e) => e.day))].map((d) => h("div", { class: "card" }, h("h2", {}, "Day " + d), ex.filter((e) => e.day === d).map((e) => h("div", { class: "item" },
        h("div", {}, h("h3", {}, e.title), h("p", { class: "hint" }, `${AUDIENCE.find((a) => a[0] === e.audience)[1]} · ${e.questions.length} questions · ${counts[e.id]} submitted`)),
        h("div", { class: "row" }, setState(e), h("button", { class: "alt sm", onclick: act(() => edit(e)) }, "Edit"), h("button", { class: "alt sm", onclick: () => take(e, back) }, "Preview"),
          counts[e.id] > 0 && e.questions.some((q) => q.type === "text") && h("button", { class: "alt sm", onclick: act(() => score(e, ex)) }, "Score"),
          counts[e.id] > 0 && h("button", { class: "alt sm", onclick: act(() => results(e)) }, "Results")))))),
      !ex.length && h("div", { class: "card" }, h("p", {}, "Nothing yet. Write a new exercise or import a prepared set."))];
  }

  /* ---------- Organizer: editor ---------- */
  async function edit(e) {
    const key = e ? await data("exercise_keys", e.id) || {} : {}, id = e?.id || rid(), n = e ? (await list("exercises", id, "answers")).length : 0;
    const twins = e?.pool ? (await list("exercises")).filter((x) => x.pool === e.pool && x.id !== id) : [];
    const title = h("input", { id: "xt", required: true, maxlength: 120, value: e?.title || "" }), day = h("input", { id: "xd", type: "number", min: 1, max: 31, required: true, value: e?.day || 1 });
    const when = select("xw", WHEN, e?.when || "before"), aud = select("xa", AUDIENCE, e?.audience || "all"), intro = h("textarea", { id: "xi", maxlength: 3000, value: e?.intro || "", style: "min-height:80px" });
    const kind = select("xf", [["none", "No figure"], ["curve", "Calculated breakthrough curve"], ["image", "Picture from my computer"]], !e?.figure ? "none" : e.figure.image ? "image" : "curve", { onchange: () => drawFig() });
    const nums = CURVE.map(([k, l, d]) => [k, h("input", { id: "c_" + k, type: "number", step: "any", value: key.curve?.[k] ?? d }), l]), pic = h("input", { id: "xp", type: "file", accept: "image/png,image/jpeg" }), alt = h("input", { id: "xl", maxlength: 400, value: e?.figure?.alt || "" });
    const figBox = h("div"), curveVals = () => Object.fromEntries(nums.map(([k, i]) => [k, Number(i.value)]));
    const drawFig = () => { const see = h("div");
      figBox.replaceChildren(...(kind.value === "curve" ? [h("div", { class: "two" }, nums.map(([, i, l]) => field(l, i))), h("p", {}, h("button", { type: "button", class: "alt sm", onclick: act(() => see.replaceChildren(figure(makeCurve(curveVals())))) }, "Show figure")), see]
        : kind.value === "image" ? [field("Picture (PNG or JPEG, up to 600 KB)", pic, e?.figure?.image && "Leave empty to keep the current picture."), field("Describe the picture for students who cannot see it", alt), e?.figure?.image && figure(e.figure)].filter(Boolean) : [])); };
    drawFig();
    let qs = (e?.questions || [{ id: rid(), type: "choice", text: "", options: [] }]).map((q) => ({ ...q, ...(key.k?.[q.id] || {}) }));
    const box = h("div");
    const draw = () => box.replaceChildren(...qs.map((q, i) => {
      const on = (k, f = (x) => x) => (ev) => { q[k] = f(ev.target.value); }, choice = q.type === "choice", p = "q" + i;
      const move = (d) => () => { [qs[i], qs[i + d]] = [qs[i + d], qs[i]]; draw(); };
      return h("div", { class: "card" }, h("div", { class: "row", style: "justify-content:space-between" }, h("h3", {}, "Question " + (i + 1)), h("div", { class: "row" },
        h("button", { type: "button", class: "alt sm", disabled: !i, onclick: move(-1) }, "Move up"), h("button", { type: "button", class: "alt sm", disabled: i === qs.length - 1, onclick: move(1) }, "Move down"),
        h("button", { type: "button", class: "danger sm", onclick: () => { if (confirm("Remove this question?")) { qs.splice(i, 1); draw(); } } }, "Remove"))),
      field("Type", select(p + "k", [["choice", "Multiple choice"], ["text", "Written answer"]], q.type, { onchange: (ev) => { q.type = ev.target.value; q.options ||= []; draw(); } })),
      field("Question", h("textarea", { id: p + "t", required: true, maxlength: 2000, value: q.text, oninput: on("text"), style: "min-height:80px" })),
      choice ? [field("Options, one per line", h("textarea", { id: p + "o", required: true, value: q.options.join("\n"), oninput: on("options", (x) => x.split("\n").map((y) => y.trim()).filter(Boolean)) }), "2 to 8 options. Do not type A, B, C."),
        field("Correct option", select(p + "c", [0, 1, 2, 3, 4, 5, 6, 7].map((x) => [String(x), letter(x)]), String(q.correct ?? 0), { onchange: on("correct", Number) }))]
        : field("Points", h("input", { id: p + "m", type: "number", min: 1, max: 10, required: true, value: q.max || 2, oninput: on("max", Number) })),
      field(choice ? "Explanation (hidden until you share answers)" : "Model answer and scoring guide (hidden until you share answers)", h("textarea", { id: p + "n", maxlength: 3000, value: q.note || "", oninput: on("note"), style: "min-height:80px" })));
    }));
    draw();
    const f = h("form", { onsubmit: act(async () => {
      if (!qs.length) return toast("Add at least one question.", true);
      const bad = qs.findIndex((q) => !q.text.trim() || (q.type === "choice" && (q.options.length < 2 || q.options.length > 8 || (q.correct ?? 0) >= q.options.length)));
      if (bad >= 0) return toast(`Question ${bad + 1}: add its text, 2 to 8 options, and a correct option that exists.`, true);
      if (n && !confirm(`${n} student(s) have already answered. Changing wording is safe. Changing the order of options or removing questions will affect their scores. Save?`)) return;
      let fig = null, curve = null;
      if (kind.value === "curve") { curve = curveVals(); fig = makeCurve(curve); }
      if (kind.value === "image") { const file = pic.files[0]; if (file && file.size > 600 * 1024) return toast("That picture is over 600 KB. Save a smaller copy.", true);
        const src = file ? await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(file); }) : e?.figure?.image;
        if (!src) return toast("Choose a picture.", true); fig = { image: src, alt: alt.value.trim() }; }
      const split = splitKeys(qs), b = writeBatch(db);
      b.set(D("exercises", id), { title: title.value.trim(), day: Number(day.value), when: when.value, audience: aud.value, intro: intro.value.trim(), figure: fig, state: e?.state || "draft", pool: e?.pool || "", questions: split.questions });
      b.set(D("exercise_keys", id), { k: split.k, curve });
      twins.forEach((x) => { b.set(D("exercises", x.id), { questions: split.questions }, { merge: true }); b.update(D("exercise_keys", x.id), { k: split.k }); });
      await b.commit(); toast("Exercise saved."); await back(); scrollTo(0, 0);
    }) }, h("div", { class: "card" }, h("h2", {}, e ? "Edit exercise" : "New exercise"), twins.length > 0 && h("p", { class: "note" }, `These questions are shared with ${twins.length} other version(s). Saving updates the questions in all of them. The title, introduction and figure change only here.`),
      field("Title students see", title), h("div", { class: "two" }, field("Day", day), field("When", when), field("Who takes it", aud)), field("Introduction (optional)", intro), field("Figure", kind), figBox), box,
    h("div", { class: "row" }, h("button", { type: "button", class: "alt", onclick: () => { qs.push({ id: rid(), type: "choice", text: "", options: [] }); draw(); } }, "Add question"), h("button", {}, "Save exercise"),
      e && h("button", { type: "button", class: "danger", onclick: act(async () => {
        if (!confirm(`Delete "${e.title}"` + (n ? ` and ${n} student submission(s)` : "") + "? This cannot be undone.")) return;
        for (const s of ["answers", "marks"]) for (const x of await list("exercises", id, s)) await deleteDoc(D("exercises", id, s, x.id));
        const b = writeBatch(db); b.delete(D("exercise_keys", id)); b.delete(D("exercises", id)); await b.commit(); toast("Deleted."); await back();
      }) }, "Delete exercise")));
    top(backTo("Back without saving", back), f);
  }
  // Students can read "questions". Only organizers can read "k" until answers are shared.
  function splitKeys(qs) {
    const k = {};
    return { k, questions: qs.map((q) => { const id = q.id || rid(); k[id] = q.type === "choice" ? { correct: q.correct ?? 0, note: q.note || "" } : { note: q.note || "" };
      return q.type === "choice" ? { id, type: "choice", text: q.text.trim(), options: q.options } : { id, type: "text", text: q.text.trim(), max: q.max || 2 }; }) };
  }
  function importer() {
    const t = h("textarea", { id: "im", required: true, style: "min-height:260px;font-family:monospace;font-size:13px" });
    top(backTo("Back", back), h("form", { class: "card", onsubmit: act(async () => {
      let j; try { j = JSON.parse(t.value); } catch { return toast("That text is incomplete or was changed. Copy the whole block again.", true); }
      const have = (await list("exercises")).map((e) => e.id), b = writeBatch(db); let added = 0, kept = 0;
      for (const e of j.exercises) {
        if (have.includes(e.id)) { kept++; continue; }
        const src = typeof e.questions === "string" ? j.sets[e.questions] : e.questions, s = splitKeys(src.map((q, i) => ({ ...q, id: "q" + (i + 1) })));
        b.set(D("exercises", e.id), { title: e.title, day: e.day, when: e.when, audience: e.audience || "all", intro: e.intro || "", figure: e.curve ? makeCurve(e.curve) : null, state: "draft", pool: typeof e.questions === "string" ? e.questions : "", questions: s.questions });
        b.set(D("exercise_keys", e.id), { k: s.k, curve: e.curve || null }); added++;
      }
      await b.commit(); toast(`${added} exercise(s) added as drafts.` + (kept ? ` ${kept} already here and left unchanged.` : "")); await back();
    }) }, h("h2", {}, "Import questions"), field("Paste the prepared text", t, "Everything arrives as a draft. Exercises that are already here are not changed."), h("button", {}, "Import")));
  }

  /* ---------- Organizer: scoring and results ---------- */
  const code = (id) => c.S().apps.find((a) => a.id === id)?.code || "Deleted applicant";
  async function score(e, all) { // Shows no name, code or day. Versions of a repeated exercise are mixed together.
    const set = e.pool ? all.filter((x) => x.pool === e.pool) : [e], me = c.me(), jobs = [];
    const mix = (s) => [...s].reduce((x, ch) => Math.imul(x ^ ch.charCodeAt(0), 16777619) >>> 0, 2166136261);
    for (const x of set) { const [ans, marks, key] = await Promise.all([list("exercises", x.id, "answers"), list("exercises", x.id, "marks"), data("exercise_keys", x.id)]);
      ans.forEach((a) => jobs.push({ x, a, key: key.k, mark: marks.find((m) => m.id === a.id + "_" + me)?.s })); }
    jobs.sort((p, q) => mix(p.a.id + p.x.id) - mix(q.a.id + q.x.id));
    const next = (i) => {
      if (i >= jobs.length) { toast("You have scored every submission here."); return back(); }
      const { x, a, key, mark } = jobs[i], qs = x.questions.filter((q) => q.type === "text");
      const f = h("form", { class: "card" }, h("h2", {}, `Submission ${i + 1} of ${jobs.length}`), h("p", { class: "hint" }, `${jobs.filter((j) => j.mark).length} scored by you.` + (e.pool ? " Submissions from different days are mixed, and the day is hidden." : "")),
        x.intro && h("p", { class: "answer" }, x.intro), figure(x.figure), qs.map((q) => h("fieldset", { class: "field" }, h("legend", { class: "answer" }, q.text), h("p", { class: "answer note" }, a.a[q.id] || "No answer"),
          h("details", { class: "field" }, h("summary", {}, "Model answer and scoring guide"), h("p", { class: "answer" }, key[q.id]?.note || "None written.")),
          h("div", { class: "scale" }, Array.from({ length: q.max + 1 }, (_, n) => h("label", {}, h("input", { type: "radio", name: q.id, value: n, required: true, checked: (mark?.[q.id] ?? (a.a[q.id] ? null : 0)) === n }), String(n)))))),
        h("div", { class: "row" }, h("button", {}, "Save and next"), i > 0 && h("button", { type: "button", class: "alt", onclick: () => next(i - 1) }, "Previous"), h("button", { type: "button", class: "alt", onclick: () => next(i + 1) }, "Skip")));
      f.addEventListener("submit", act(async () => { const s = Object.fromEntries([...new FormData(f)].map(([k, v]) => [k, Number(v)]));
        await setDoc(D("exercises", x.id, "marks", a.id + "_" + me), { s, by: me, appId: a.id, at: serverTimestamp() }); jobs[i].mark = s; next(i + 1); }));
      top(backTo("Back to exercises", back), f);
    };
    next(Math.max(0, jobs.findIndex((j) => !j.mark)));
  }
  async function points(e) { // One row per student, question and scorer.
    const [ans, marks, key] = await Promise.all([list("exercises", e.id, "answers"), list("exercises", e.id, "marks"), data("exercise_keys", e.id)]);
    return ans.flatMap((a) => e.questions.flatMap((q, i) => { const v = a.a[q.id] || "", row = { id: a.id, i, q, v };
      if (q.type === "choice") return [{ ...row, pts: v !== "" && +v === key.k[q.id].correct ? 1 : 0, max: 1, by: "automatic" }];
      const m = marks.filter((x) => x.appId === a.id && x.s[q.id] != null); return m.length ? m.map((x) => ({ ...row, pts: x.s[q.id], max: q.max, by: x.by })) : [{ ...row, pts: null, max: q.max, by: "" }]; }));
  }
  async function results(e) {
    const p = await points(e), ids = [...new Set(p.map((r) => r.id))].sort((a, b) => code(a).localeCompare(code(b))), of = (id, i) => mean(p.filter((r) => r.id === id && r.i === i && r.pts != null).map((r) => r.pts));
    const fmt = (x) => x == null ? "–" : String(Math.round(x * 100) / 100);
    show(backTo("Back to exercises", back), h("h1", {}, e.title), h("p", {}, "Written answers show the average when two people have scored them. A dash means not scored yet."),
      h("div", { class: "card" }, e.questions.map((q, i) => { const got = ids.map((id) => of(id, i)).filter((x) => x != null), m = q.type === "choice" ? 1 : q.max;
        return h("div", { class: "item" }, h("div", {}, h("h3", { class: "answer" }, `${i + 1}. ${q.text}`), q.type === "choice" && h("p", { class: "hint" }, q.options.map((o, n) => `${letter(n)}: ${p.filter((r) => r.i === i && r.v === String(n)).length}`).join(" · ") + ` · No answer: ${p.filter((r) => r.i === i && r.v === "").length}`)),
          h("strong", {}, got.length ? `${Math.round(mean(got) / m * 100)}%` : "Not scored")); })),
      h("div", { class: "scroll card" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Code"), e.questions.map((q, i) => h("th", { class: "n" }, `Q${i + 1} (${q.type === "choice" ? 1 : q.max})`)))),
        h("tbody", {}, ids.map((id) => h("tr", {}, h("td", {}, code(id)), e.questions.map((q, i) => h("td", { class: "n" }, fmt(of(id, i))))))))));
    scrollTo(0, 0);
  }
  async function exportCsv(ex) {
    const cell = (v) => { v = String(v ?? ""); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
    const groups = Object.fromEntries((await list("groups")).map((g) => [g.id, g.g])), lv = (id) => c.S().apps.find((a) => a.id === id)?.level, out = [["code", "level", "group", "day", "when", "exercise_id", "exercise", "repeated_set", "question", "type", "answer", "points", "max_points", "scored_by"]];
    for (const e of ex) for (const r of await points(e)) out.push([code(r.id), lv(r.id), groups[r.id], e.day, e.when, e.id, e.title, e.pool, r.i + 1, r.q.type, r.q.type === "choice" ? (r.v === "" ? "" : letter(+r.v)) : r.v, r.pts, r.max, r.by]);
    const url = URL.createObjectURL(new Blob(["\ufeff" + out.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
    h("a", { href: url, download: "exercise-results.csv" }).click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  // Used when an application is deleted, so that no answers are left behind.
  async function forget(appId) {
    for (const e of await list("exercises")) { await deleteDoc(D("exercises", e.id, "answers", appId));
      for (const m of (await list("exercises", e.id, "marks")).filter((x) => x.appId === appId)) await deleteDoc(D("exercises", e.id, "marks", m.id)); }
    await deleteDoc(D("groups", appId));
  }
  return { studentCard, tab, forget };
}
