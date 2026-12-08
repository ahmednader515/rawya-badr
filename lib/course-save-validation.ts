import { z } from "zod";
import type { CourseAutosaveBody } from "./course-content-save";

const text = z.string();
const option = z.object({ text, isCorrect: z.boolean() });
export const courseSaveSchema = z.object({
  titleAr: text, titleEn: text, descriptionAr: text, descriptionEn: text,
  shortDescAr: text.optional(), shortDescEn: text.optional(), imageUrl: text.optional(),
  price: z.number().finite().min(0), isPublished: z.boolean().optional(),
  ratingRequired: z.boolean().optional(), acceptsHomework: z.boolean().optional(),
  accessDays: z.number().int().min(1).max(3650).nullable().optional(),
  maxQuizAttempts: z.number().int().min(1).nullable().optional(),
  certKind: z.enum(["ceu", "pdu"]).nullable().optional(),
  creditPoints: z.number().finite().min(0).nullable().optional(),
  creditCategory: z.enum(["general", "ethics", "supervision"]).nullable().optional(),
  categoryId: text.nullable().optional(), categoryNameAr: text.optional(), categoryNameEn: text.optional(),
  lessons: z.array(z.object({
    id: text.optional(), title: text, titleAr: text.optional(), videoUrl: text.optional(),
    content: text.optional(), pdfUrl: text.optional(), acceptsHomework: z.boolean().optional(), homeworkImageUrl: text.optional(),
  })),
  quizzes: z.array(z.object({
    id: text.optional(), title: text, timeLimitMinutes: z.number().int().min(1).nullable().optional(),
    questions: z.array(z.object({
      id: text.optional(), type: z.enum(["MULTIPLE_CHOICE", "ESSAY", "TRUE_FALSE"]),
      questionText: text, questionImageUrl: text.optional(), options: z.array(option).optional(),
    })),
  })),
  contentOrder: z.array(z.object({ type: z.enum(["lesson", "quiz"]), index: z.number().int().min(0) })),
}).superRefine((body, ctx) => {
  for (const rows of [body.lessons, body.quizzes, body.quizzes.flatMap((q) => q.questions)]) {
    const ids = rows.flatMap((row) => row.id ? [row.id] : []);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "Duplicate content ids" });
  }
});

export function hasCourseContent(body: CourseAutosaveBody): boolean {
  return [body.titleAr, body.titleEn, body.descriptionAr, body.descriptionEn, body.shortDescAr,
    body.shortDescEn, body.imageUrl, body.categoryId, body.categoryNameAr, body.categoryNameEn,
    body.certKind, body.creditCategory].some((value) => value?.trim()) ||
    Boolean(body.price || body.accessDays || body.maxQuizAttempts || body.creditPoints || body.ratingRequired) ||
    (body.lessons ?? []).some((l) => [l.title, l.titleAr, l.videoUrl, l.content, l.pdfUrl].some((v) => v?.trim())) ||
    (body.quizzes ?? []).some((q) => q.title.trim() || q.timeLimitMinutes || q.questions.some((qt) =>
      qt.questionText.trim() || qt.questionImageUrl?.trim() || qt.options?.some((o) => o.text.trim())));
}

export function hasPublishFields(body: { titleAr?: string; titleEn?: string; descriptionAr?: string; descriptionEn?: string }) {
  return [body.titleAr, body.titleEn, body.descriptionAr, body.descriptionEn]
    .every((value) => value?.trim() && !["Draft", "مسودة", "-"].includes(value.trim()));
}

/** Keep older API field names on the same validated save path. */
export function parseLegacyCoursePayload(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return courseSaveSchema.safeParse(null);
  const body = input as Record<string, unknown>;
  return courseSaveSchema.safeParse({
    ...body,
    titleAr: body.titleAr ?? body.title ?? "", titleEn: body.titleEn ?? body.title ?? "",
    descriptionAr: body.descriptionAr ?? body.description ?? "", descriptionEn: body.descriptionEn ?? "",
    shortDescAr: body.shortDescAr ?? body.shortDesc, categoryNameAr: body.categoryNameAr ?? body.categoryName,
    price: body.price ?? 0, lessons: body.lessons ?? [], quizzes: body.quizzes ?? [], contentOrder: body.contentOrder ?? [],
    ...(body.accessDays !== undefined && { accessDays: body.accessDays === null || body.accessDays === "" ? null : Number(body.accessDays) }),
    ...(body.creditPoints !== undefined && { creditPoints: body.creditPoints === null || body.creditPoints === "" ? null : Number(body.creditPoints) }),
  });
}
