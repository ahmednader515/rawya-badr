import { randomUUID } from "node:crypto";
import { sql, ensureCourseSaveSchema } from "./db";
import { revalidateHomepageCaches } from "./revalidate-homepage";
import { prepareCourseContent, type CourseAutosaveBody } from "./course-content-save";

type Fields = {
  title: string; title_ar: string; description: string; description_en: string;
  short_desc: string | null; short_desc_en: string | null; image_url: string | null;
  price: number; is_published?: boolean; max_quiz_attempts: number | null;
  category_id?: string | null; accepts_homework?: boolean; rating_required?: boolean;
  access_days?: number | null; cert_kind?: string | null; credit_points?: number | null;
  credit_category?: string | null;
};

/** All course and content mutations commit together. Row locks serialize concurrent editors. */
export async function saveCourseAtomic(
  courseId: string, fields: Fields, body: CourseAutosaveBody,
  creation?: { userId: string; slug: string },
) {
  await ensureCourseSaveSchema();
  const { lessons, quizzes, contentOrder } = prepareCourseContent(body);
  const lessonIds = lessons.map((l) => l.id ?? randomUUID());
  const quizIds = quizzes.map((q) => q.id ?? randomUUID());
  const questionIds = quizzes.map((q) => (q.questions ?? []).map((qt) => qt.id ?? randomUUID()));

  await sql.transaction((tx) => {
    const queries = [];
    if (creation) queries.push(tx`
      INSERT INTO "Course" (id, slug, created_by_id, title, title_ar, description, description_en, price, is_published)
      VALUES (${courseId}, ${creation.slug}, ${creation.userId}, ${fields.title}, ${fields.title_ar}, ${fields.description}, ${fields.description_en}, ${fields.price}, false)
      ON CONFLICT (id) DO NOTHING
    `);
    queries.push(tx`SELECT id FROM "Course" WHERE id = ${courseId} FOR UPDATE`);
    if (creation) {
      queries.push(tx`SELECT pg_advisory_xact_lock(719438201)`);
      queries.push(tx`
        UPDATE "Course" SET public_code = (
          SELECT 'rb-' || CASE WHEN n < 1000 THEN lpad(n::text, 3, '0') ELSE n::text END
          FROM (SELECT COALESCE(MAX(substring(public_code from 4)::bigint), 0) + 1 AS n
            FROM "Course" WHERE public_code ~ '^rb-[0-9]+$') next_code
        ) WHERE id = ${courseId} AND public_code IS NULL
      `);
    }
    // An id supplied by a client must never move or overwrite another course's content.
    queries.push(tx`
      SELECT 1 / CASE WHEN
        EXISTS (SELECT 1 FROM "Lesson" WHERE id = ANY(${lessonIds}::text[]) AND course_id <> ${courseId}) OR
        EXISTS (SELECT 1 FROM "Quiz" WHERE id = ANY(${quizIds}::text[]) AND course_id <> ${courseId}) OR
        EXISTS (SELECT 1 FROM "Question" q JOIN "Quiz" z ON z.id = q.quiz_id
          WHERE q.id = ANY(${questionIds.flat()}::text[]) AND z.course_id <> ${courseId})
      THEN 0 ELSE 1 END AS valid_content_ownership
    `);
    const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
    queries.push(tx(`UPDATE "Course" SET ${entries.map(([key], i) => `"${key}" = $${i + 2}`).join(", ")}, updated_at = NOW() WHERE id = $1`,
      [courseId, ...entries.map(([, value]) => value)]));

    queries.push(tx`DELETE FROM "Lesson" WHERE course_id = ${courseId} AND NOT (id = ANY(${lessonIds}::text[]))`);
    for (const [i, l] of lessons.entries()) {
      const id = lessonIds[i];
      const order = contentOrder.findIndex((e) => e.type === "lesson" && e.index === i);
      const includesArabicTitle = body.lessons?.some((row) => row.id === l.id && row.titleAr !== undefined) ?? false;
      queries.push(tx`
        INSERT INTO "Lesson" (id, course_id, title, title_ar, slug, content, video_url, pdf_url, "order")
        VALUES (${id}, ${courseId}, ${l.title}, ${l.titleAr ?? null}, ${`lesson-${id}`}, ${l.content ?? null}, ${l.videoUrl ?? null}, ${l.pdfUrl ?? null}, ${order})
        ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title,
          title_ar = CASE WHEN ${includesArabicTitle} THEN EXCLUDED.title_ar ELSE "Lesson".title_ar END,
          content = EXCLUDED.content, video_url = EXCLUDED.video_url, pdf_url = EXCLUDED.pdf_url, "order" = EXCLUDED."order", updated_at = NOW()
        WHERE "Lesson".course_id = EXCLUDED.course_id
      `);
    }
    queries.push(tx`DELETE FROM "Quiz" WHERE course_id = ${courseId} AND NOT (id = ANY(${quizIds}::text[]))`);
    for (const [i, q] of quizzes.entries()) {
      const id = quizIds[i];
      const order = contentOrder.findIndex((e) => e.type === "quiz" && e.index === i);
      queries.push(tx`
        INSERT INTO "Quiz" (id, course_id, title, "order", time_limit_minutes)
        VALUES (${id}, ${courseId}, ${q.title}, ${order}, ${q.timeLimitMinutes ?? null})
        ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, "order" = EXCLUDED."order",
          time_limit_minutes = EXCLUDED.time_limit_minutes, updated_at = NOW()
        WHERE "Quiz".course_id = EXCLUDED.course_id
      `);
      queries.push(tx`DELETE FROM "Question" WHERE quiz_id = ${id} AND NOT (id = ANY(${questionIds[i]}::text[]))`);
      for (const [j, qt] of q.questions.entries()) {
        const questionId = questionIds[i][j];
        queries.push(tx`SELECT 1 / CASE WHEN EXISTS (
          SELECT 1 FROM "Question" WHERE id = ${questionId} AND quiz_id <> ${id}
        ) THEN 0 ELSE 1 END AS valid_question_parent`);
        queries.push(tx`
          INSERT INTO "Question" (id, quiz_id, type, question_text, question_image_url, "order")
          VALUES (${questionId}, ${id}, ${qt.type}, ${qt.questionText}, ${qt.questionImageUrl ?? null}, ${j + 1})
          ON CONFLICT (id) DO UPDATE SET type = EXCLUDED.type, question_text = EXCLUDED.question_text,
            question_image_url = EXCLUDED.question_image_url, "order" = EXCLUDED."order", updated_at = NOW()
          WHERE "Question".quiz_id = EXCLUDED.quiz_id
        `);
        queries.push(tx`DELETE FROM "QuestionOption" WHERE question_id = ${questionId}`);
        for (const o of qt.options ?? []) queries.push(tx`
          INSERT INTO "QuestionOption" (id, question_id, text, is_correct)
          VALUES (${randomUUID()}, ${questionId}, ${o.text}, ${o.isCorrect})
        `);
      }
    }
    return queries;
  });
  revalidateHomepageCaches();
}
