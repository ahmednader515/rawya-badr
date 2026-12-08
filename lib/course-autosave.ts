import { NextResponse } from "next/server";
import { canManageCourse } from "@/lib/permissions";
import type { UserRole } from "@/lib/types";
import {
  createCategory,
  categoryIsManageableOnDashboard,
  findCategoryByNameForDashboard,
  getCourseById,
} from "@/lib/db";
import {
  normalizeDraftCourseFields,
  type CourseAutosaveBody,
} from "@/lib/course-content-save";

import { saveCourseAtomic } from "./course-save-db";
import { courseSaveSchema, hasCourseContent, hasPublishFields } from "./course-save-validation";

async function resolveCategoryId(
  body: CourseAutosaveBody,
  userId: string,
  role: UserRole,
  currentCategoryId: string | null,
): Promise<{ id?: string | null; invalid?: boolean }> {
  const catNameAr = body.categoryNameAr?.trim();
  const catNameEn = body.categoryNameEn?.trim();
  if (catNameAr || catNameEn) {
    let cat =
      (catNameAr ? await findCategoryByNameForDashboard(catNameAr, userId, role) : null) ??
      (catNameEn ? await findCategoryByNameForDashboard(catNameEn, userId, role) : null);
    if (!cat) {
      const slugBase = catNameEn || catNameAr || "cat";
      const slugCat = slugBase.toLowerCase().replace(/\s+/g, "-").replace(/[^\w\u0600-\u06FF-]+/g, "") || "cat";
      cat = await createCategory({
        name: catNameEn || catNameAr || slugBase,
        name_ar: catNameAr || catNameEn || slugBase,
        slug: `${slugCat}-${Date.now()}`,
        created_by_id: userId,
      });
    }
    return { id: cat.id };
  }

  if (body.categoryId === undefined) {
    return {};
  }

  if (body.categoryId === null || body.categoryId === "") {
    return { id: null };
  }

  const incoming = String(body.categoryId).trim();
  if (incoming !== currentCategoryId) {
    const ok = await categoryIsManageableOnDashboard(incoming, userId, role);
    if (!ok) return { invalid: true };
  }
  return { id: incoming };
}

export async function autosaveCourse(
  courseId: string,
  body: CourseAutosaveBody,
  userId: string,
  role: UserRole,
  options: { publish?: boolean; creation?: { userId: string; slug: string } },
) {
  const parsed = courseSaveSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "بيانات الدورة غير صالحة" }, { status: 400 });
  body = parsed.data;
  if (options.publish) body.isPublished = true;
  if (options.creation && !hasCourseContent(parsed.data)) return NextResponse.json({ error: "المسودة فارغة" }, { status: 400 });
  if (options.publish && !hasPublishFields(body)) return NextResponse.json({ error: "العنوان والوصف بالعربية والإنجليزية مطلوبان للنشر" }, { status: 400 });
  const course = options.creation ? { id: courseId, createdById: userId, categoryId: null } : await getCourseById(courseId);
  if (!course) {
    return NextResponse.json({ error: "الدورة غير موجودة" }, { status: 404 });
  }

  const createdBy =
    (course as { createdById?: string | null }).createdById ??
    (course as { created_by_id?: string | null }).created_by_id ??
    null;
  if (!canManageCourse(role, userId, createdBy)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  if (options.publish !== false && (course as { isPublished?: boolean }).isPublished && !hasPublishFields(body)) {
    return NextResponse.json({ error: "العنوان والوصف مطلوبان للدورة المنشورة" }, { status: 400 });
  }

  const currentCategoryId =
    (course as { categoryId?: string | null }).categoryId ??
    (course as { category_id?: string | null }).category_id ??
    null;

  const normalized = normalizeDraftCourseFields(body);
  const categoryResult = await resolveCategoryId(body, userId, role, currentCategoryId);
  if (categoryResult.invalid) {
    return NextResponse.json({ error: "القسم غير صالح أو غير مسموح" }, { status: 400 });
  }

  const {
    parseCourseCertKind,
    parseCourseCreditCategory,
    parseCourseCreditPoints,
  } = await import("@/lib/course-cert-meta");

  await saveCourseAtomic(courseId, {
    title: normalized.titleEn,
    title_ar: normalized.titleAr,
    description: normalized.descriptionAr,
    description_en: normalized.descriptionEn,
    short_desc: normalized.shortDescAr,
    short_desc_en: normalized.shortDescEn,
    image_url: normalized.imageUrl,
    price: normalized.price,
    ...(options.publish !== undefined && { is_published: options.publish }),
    max_quiz_attempts: normalized.maxQuizAttempts,
    ...(categoryResult.id !== undefined && { category_id: categoryResult.id }),
    ...(body.acceptsHomework !== undefined && { accepts_homework: body.acceptsHomework }),
    ...(body.ratingRequired !== undefined && { rating_required: body.ratingRequired }),
    ...(body.accessDays !== undefined && {
      access_days:
        body.accessDays === null
          ? null
          : (() => {
              const n = Number(body.accessDays);
              return Number.isFinite(n) && n >= 1 ? Math.min(3650, Math.floor(n)) : null;
            })(),
    }),
    ...(body.certKind !== undefined && {
      cert_kind: parseCourseCertKind(body.certKind),
    }),
    ...(body.creditPoints !== undefined && {
      credit_points:
        body.creditPoints === null ? null : parseCourseCreditPoints(body.creditPoints),
    }),
    ...(body.creditCategory !== undefined && {
      credit_category: parseCourseCreditCategory(body.creditCategory),
    }),
  }, body, options.creation);

  return NextResponse.json({ id: courseId, savedAt: new Date().toISOString() });
}
