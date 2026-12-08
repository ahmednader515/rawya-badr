/* eslint-disable @typescript-eslint/no-require-imports -- CJS test runner and mocked TypeScript loader. */
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

// Load the actual TypeScript modules without adding a second application build tool.
function loader(mocks = {}, globals = {}) {
  const cache = new Map();
  function load(file) {
    file = path.resolve(__dirname, "..", file);
    if (cache.has(file)) return cache.get(file).exports;
    const compiledModule = { exports: {} };
    cache.set(file, compiledModule);
    const source = ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText;
    const localRequire = (id) => {
      if (Object.hasOwn(mocks, id)) return mocks[id];
      if (id.startsWith("@/") || id.startsWith(".")) {
        let target = id.startsWith("@/") ? path.resolve(__dirname, "..", id.slice(2)) : path.resolve(path.dirname(file), id);
        if (!path.extname(target)) target += ".ts";
        return load(target);
      }
      return require(id);
    };
    vm.runInNewContext(source, {
      module: compiledModule, exports: compiledModule.exports, require: localRequire,
      crypto: globalThis.crypto, structuredClone, fetch, console, setTimeout, clearTimeout, ...globals,
    }, { filename: file });
    return compiledModule.exports;
  }
  return load;
}

const load = loader();
const { CourseSaveClient } = load("lib/course-save-client.ts");
const { prepareCourseContent, filterContentOrder } = load("lib/course-content-save.ts");
const { courseSaveSchema, hasCourseContent } = load("lib/course-save-validation.ts");
const payload = () => ({ titleAr: "دورة", titleEn: "Course", descriptionAr: "وصف", descriptionEn: "Description", price: 0, lessons: [], quizzes: [], contentOrder: [] });
const ok = () => Response.json({ id: "course" });
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

test("simultaneous first saves create one course and retain the newest edit", async () => {
  const calls = [];
  let release;
  const client = new CourseSaveClient(null, async (url, init) => {
    calls.push({ url, ...init });
    if (calls.length === 1) await new Promise((resolve) => { release = resolve; });
    return ok();
  });
  const first = client.save({ payload: payload() });
  const second = client.save({ payload: { ...payload(), titleEn: "Newest" } });
  await flush();
  assert.equal(calls.length, 1);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(calls.map((c) => c.method), ["POST", "PUT"]);
  assert.equal(JSON.parse(calls[1].body).titleEn, "Newest");
});

test("publish waits for autosave; delayed draft saves cannot undo publication", async () => {
  const calls = [];
  const client = new CourseSaveClient(null, async (url, init) => { calls.push({ url, ...init }); return ok(); });
  await Promise.all([
    client.save({ payload: payload() }),
    client.save({ publish: true, payload: payload() }),
    client.save({ payload: { ...payload(), titleEn: "Late draft" } }),
  ]);
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /publish=1$/);
});

test("failed and lost responses can retry with the same creation key", async () => {
  const bodies = [];
  const client = new CourseSaveClient(null, async (_, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) throw new Error("lost response");
    return ok();
  });
  await assert.rejects(client.save({ payload: payload() }));
  await client.save({ payload: { ...payload(), titleEn: "Retry edit" } });
  assert.equal(bodies[0].creationKey, bodies[1].creationKey);
  assert.equal(bodies[1].payload.titleEn, "Retry edit");
});

test("unchanged saves are deduplicated, request snapshots cannot mutate later", async () => {
  const calls = [];
  const client = new CourseSaveClient("course", async (_, init) => { calls.push(JSON.parse(init.body)); return ok(); });
  const body = payload();
  const saving = client.save({ payload: body });
  body.titleEn = "Changed after save started";
  await saving;
  await client.save({ payload: payload() });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].titleEn, "Course");
});

test("draft filtering remaps mixed content order and retains unfinished quiz answers", () => {
  const result = prepareCourseContent({
    lessons: [{ id: "blank", title: "" }, { id: "lesson", title: "Lesson" }],
    quizzes: [{ id: "quiz", title: "", questions: [{ id: "question", type: "MULTIPLE_CHOICE", questionText: "", options: [{ text: "unfinished answer", isCorrect: false }] }] }],
    contentOrder: [{ type: "quiz", index: 0 }, { type: "lesson", index: 1 }, { type: "lesson", index: 0 }],
  });
  assert.equal(result.lessons[0].id, "lesson");
  assert.equal(result.quizzes[0].questions[0].id, "question");
  assert.equal(result.quizzes[0].questions[0].options[0].text, "unfinished answer");
  assert.equal(JSON.stringify(result.contentOrder), JSON.stringify([{ type: "quiz", index: 0 }, { type: "lesson", index: 0 }]));
  assert.equal(filterContentOrder([{ type: "lesson", index: 0 }, { type: "lesson", index: 0 }], 1, 1).length, 2);
});

test("empty drafts, malformed content, negative prices and duplicate ids are rejected", () => {
  const empty = { ...payload(), titleAr: "", titleEn: "", descriptionAr: "", descriptionEn: "" };
  assert.equal(hasCourseContent(empty), false);
  assert.equal(courseSaveSchema.safeParse(null).success, false);
  assert.equal(courseSaveSchema.safeParse({ ...payload(), price: -1 }).success, false);
  assert.equal(courseSaveSchema.safeParse({ ...payload(), lessons: [{ id: "same", title: "A" }, { id: "same", title: "B" }] }).success, false);
});

function hookHarness(initialId = null, initialPayload = payload()) {
  const slots = [], effects = [], timers = new Map(), calls = [];
  let cursor = 0, timerId = 0, body = initialPayload, hook;
  const react = {
    useRef(value) { const i = cursor++; return slots[i] ??= { current: value }; },
    useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = value; return [slots[i], (next) => { slots[i] = next; }]; },
    useCallback(fn) { return fn; },
    useEffect(fn) { if (!effects.length) effects.push(fn()); },
  };
  const localLoad = loader({ react }, {
    fetch: async (url, init) => { calls.push({ url, ...init }); return ok(); },
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    window: { addEventListener() {}, removeEventListener() {} },
  });
  const { useCourseAutosave } = localLoad("hooks/useCourseAutosave.ts");
  function render() { cursor = 0; hook = useCourseAutosave({ courseId: initialId, getPayload: () => body }); return hook; }
  return { calls, render, edit(next) { body = next; }, async tick() { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach((fn) => fn()); await flush(); }, cleanup() { effects.forEach((fn) => fn?.()); } };
}

test("opening new or existing forms does not create or save courses", async () => {
  for (const id of [null, "existing"]) {
    const h = hookHarness(id);
    h.render().scheduleSave();
    await h.tick();
    assert.equal(h.calls.length, 0);
    h.cleanup();
  }
});

test("debounce saves only the latest edit, then stops; navigation flushes pending changes", async () => {
  const h = hookHarness("existing");
  h.render();
  h.edit({ ...payload(), titleEn: "A" }); h.render().scheduleSave();
  h.edit({ ...payload(), titleEn: "B" }); h.render().scheduleSave();
  await h.tick();
  assert.equal(h.calls.length, 1);
  assert.equal(JSON.parse(h.calls[0].body).titleEn, "B");
  h.render().scheduleSave(); await h.tick();
  assert.equal(h.calls.length, 1);
  h.edit({ ...payload(), titleEn: "C" }); h.render().scheduleSave(); h.cleanup();
  await h.tick(); assert.equal(h.calls.length, 2);
  assert.equal(JSON.parse(h.calls[1].body).titleEn, "C");
});

test("empty placeholder changes create no draft; the first real edit creates just one", async () => {
  const empty = { ...payload(), titleAr: "", titleEn: "", descriptionAr: "", descriptionEn: "" };
  const h = hookHarness(null, empty);
  h.render();
  h.edit({ ...empty, lessons: [{ id: "placeholder", title: "" }] }); h.render().scheduleSave();
  await h.tick(); assert.equal(h.calls.length, 0);
  h.edit({ ...empty, titleAr: "بدء الدورة" }); h.render().scheduleSave();
  await h.tick(); assert.equal(h.calls.length, 1); assert.equal(h.calls[0].method, "POST");
  h.render().scheduleSave(); await h.tick(); assert.equal(h.calls.length, 1);
  h.edit(empty); h.render().scheduleSave(); await h.tick();
  assert.equal(h.calls.length, 2); assert.equal(h.calls[1].method, "PUT");
  h.cleanup();
});

test("retrying draft creation updates the same course with the latest payload", async () => {
  const saves = [];
  const localLoad = loader({
    "next-auth": { getServerSession: async () => ({ user: { id: "teacher", role: "TEACHER" } }) },
    "@/lib/auth": { authOptions: {} },
    "@/lib/db": { getCourseById: async () => ({ id: "already-created" }) },
    "@/lib/course-autosave": { autosaveCourse: async (...args) => { saves.push(args); return Response.json({ id: args[0] }); } },
  });
  const { POST } = localLoad("app/api/dashboard/courses/draft/route.ts");
  const request = { json: async () => ({ creationKey: "00000000-0000-4000-8000-000000000000", payload: payload() }), nextUrl: new URL("https://example.test/api/dashboard/courses/draft") };
  const first = await POST(request), second = await POST(request);
  assert.equal(first.status, 200); assert.equal(second.status, 200);
  assert.equal(saves[0][0], saves[1][0]); assert.equal(saves[1][1].titleEn, "Course");
  assert.equal(saves[1][4].creation, undefined);
  assert.equal((await POST({ ...request, json: async () => ({ forceNew: true }) })).status, 400);
});

test("autosave preserves publication and validates publishing on the server", async () => {
  const saved = [];
  const localLoad = loader({
    "@/lib/db": { getCourseById: async () => ({ id: "course", createdById: "teacher", isPublished: true, categoryId: null }) },
    "./course-save-db": { saveCourseAtomic: async (...args) => { saved.push(args); } },
  });
  const { autosaveCourse } = localLoad("lib/course-autosave.ts");
  assert.equal((await autosaveCourse("course", { ...payload(), isPublished: false }, "teacher", "TEACHER", {})).status, 200);
  assert.equal(Object.hasOwn(saved[0][1], "is_published"), false);
  assert.equal((await autosaveCourse("course", payload(), "other", "TEACHER", {})).status, 403);
  assert.equal((await autosaveCourse("course", { ...payload(), titleEn: "" }, "teacher", "TEACHER", { publish: true })).status, 400);
  assert.equal((await autosaveCourse("course", payload(), "teacher", "TEACHER", { publish: false })).status, 200);
  assert.equal(saved.at(-1)[1].is_published, false);
});

// Optional PostgreSQL integration: every table is temporary and drops at commit.
// These tests neither read nor modify application tables or user courses.
const dbTests = process.env.COURSE_SAVE_DB_TESTS === "1";
function isolatedDatabase() {
  require("dotenv").config({ quiet: true });
  const { neon } = require("@neondatabase/serverless");
  const realSql = neon(process.env.DATABASE_URL);
  let verify = (tx) => [tx`SELECT 1`], results;
  const fixture = (tx) => [
    tx`CREATE TEMP TABLE "Course" (id text PRIMARY KEY, slug text UNIQUE, created_by_id text, title text, title_ar text,
      description text, description_en text, short_desc text, short_desc_en text, image_url text, price numeric,
      is_published boolean DEFAULT false, max_quiz_attempts int, category_id text, access_days int,
      cert_kind text, credit_points numeric, credit_category text, accepts_homework boolean, rating_required boolean,
      public_code text UNIQUE, updated_at timestamptz DEFAULT now()) ON COMMIT DROP`,
    tx`CREATE TEMP TABLE "Lesson" (id text PRIMARY KEY, course_id text REFERENCES "Course" ON DELETE CASCADE,
      title text, title_ar text, slug text, content text, video_url text, pdf_url text, "order" int, updated_at timestamptz DEFAULT now()) ON COMMIT DROP`,
    tx`CREATE TEMP TABLE "Quiz" (id text PRIMARY KEY, course_id text REFERENCES "Course" ON DELETE CASCADE,
      title text, "order" int, time_limit_minutes int, updated_at timestamptz DEFAULT now()) ON COMMIT DROP`,
    tx`CREATE TEMP TABLE "Question" (id text PRIMARY KEY, quiz_id text REFERENCES "Quiz" ON DELETE CASCADE,
      type text, question_text text, question_image_url text, "order" int, updated_at timestamptz DEFAULT now()) ON COMMIT DROP`,
    tx`CREATE TEMP TABLE "QuestionOption" (id text PRIMARY KEY, question_id text REFERENCES "Question" ON DELETE CASCADE,
      text text, is_correct boolean) ON COMMIT DROP`,
    tx`CREATE TEMP TABLE "QuizAttempt" (id text PRIMARY KEY, quiz_id text REFERENCES "Quiz" ON DELETE CASCADE) ON COMMIT DROP`,
    tx`INSERT INTO "Course" (id, slug, title, is_published) VALUES ('existing', 'existing', 'Original', true)`,
    tx`INSERT INTO "Lesson" (id, course_id, title, title_ar, slug) VALUES ('lesson', 'existing', 'Original lesson', 'عنوان الحصة', 'original-link')`,
    tx`INSERT INTO "Quiz" (id, course_id, title) VALUES ('quiz', 'existing', 'Original quiz')`,
    tx`INSERT INTO "Question" (id, quiz_id, type, question_text) VALUES ('question', 'quiz', 'ESSAY', 'Original question')`,
    tx`INSERT INTO "QuizAttempt" (id, quiz_id) VALUES ('attempt', 'quiz')`,
  ];
  const sql = { transaction: async (build) => {
    const all = await realSql.transaction((tx) => [...fixture(tx), ...build(tx), ...verify(tx)]);
    results = all.at(-1);
  } };
  const localLoad = loader({ "./db": { sql, ensureCourseSaveSchema: async () => {} }, "./revalidate-homepage": { revalidateHomepageCaches() {} } });
  return { save: localLoad("lib/course-save-db.ts").saveCourseAtomic, verify(fn) { verify = fn; }, results() { return results; } };
}
const fields = () => ({ title: "Saved", title_ar: "دورة", description: "وصف", description_en: "Description", short_desc: null, short_desc_en: null, image_url: null, price: 0, max_quiz_attempts: null });
const existingContent = () => ({ ...payload(), lessons: [{ id: "lesson", title: "Updated lesson" }], quizzes: [{ id: "quiz", title: "Updated quiz", questions: [{ id: "question", type: "ESSAY", questionText: "Updated essay" }] }] });

test("PostgreSQL: atomic edits retain quiz attempts, lesson links, ids and publication", { skip: !dbTests }, async () => {
  const db = isolatedDatabase();
  db.verify((tx) => [tx`SELECT c.title, c.is_published, l.slug, l.title_ar, q.question_text, a.id AS attempt_id
    FROM "Course" c JOIN "Lesson" l ON l.course_id = c.id JOIN "Quiz" z ON z.course_id = c.id
    JOIN "Question" q ON q.quiz_id = z.id JOIN "QuizAttempt" a ON a.quiz_id = z.id WHERE c.id = 'existing'`]);
  await db.save("existing", fields(), existingContent());
  assert.deepEqual(db.results(), [{ title: "Saved", is_published: true, slug: "original-link", title_ar: "عنوان الحصة", question_text: "Updated essay", attempt_id: "attempt" }]);
});

test("PostgreSQL: new courses and their content commit together with public codes", { skip: !dbTests }, async () => {
  const db = isolatedDatabase();
  db.verify((tx) => [tx`SELECT c.public_code, c.is_published, count(l.id)::int AS lessons FROM "Course" c
    JOIN "Lesson" l ON l.course_id = c.id WHERE c.id = 'new' GROUP BY c.id, c.public_code, c.is_published`]);
  await db.save("new", { ...fields(), is_published: true }, { ...payload(), lessons: [{ id: "new-lesson", title: "New lesson" }] }, { userId: "teacher", slug: "new" });
  assert.deepEqual(db.results(), [{ public_code: "rb-001", is_published: true, lessons: 1 }]);
});

test("PostgreSQL: foreign content ids abort the transaction", { skip: !dbTests }, async () => {
  const db = isolatedDatabase();
  await assert.rejects(db.save("new", fields(), existingContent(), { userId: "teacher", slug: "new" }), /division by zero/);
});
