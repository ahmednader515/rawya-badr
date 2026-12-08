import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { canManageCourse } from "@/lib/permissions";
import {
  getCourseById,
  getCourseForEdit,
  updateCourse,
  deleteCourse,
} from "@/lib/db";
import { autosaveCourse } from "@/lib/course-autosave";
import { hasPublishFields, parseLegacyCoursePayload } from "@/lib/course-save-validation";
import type { UserRole } from "@/lib/types";

/** Toggle publish without rewriting lessons or quizzes. */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const { id } = await params;
  let body: { isPublished?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
  }

  if (!body || typeof body.isPublished !== "boolean") {
    return NextResponse.json({ error: "حالة النشر غير صالحة" }, { status: 400 });
  }

  const course = await getCourseById(id);
  if (!course) {
    return NextResponse.json({ error: "الدورة غير موجودة" }, { status: 404 });
  }
  const createdBy =
    (course as { createdById?: string | null; created_by_id?: string | null }).createdById ??
    (course as { created_by_id?: string | null }).created_by_id ??
    null;
  if (!canManageCourse(session.user.role, session.user.id, createdBy)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  if (body.isPublished && !hasPublishFields({ titleAr: (course as { titleAr?: string }).titleAr ?? course.title_ar ?? "", titleEn: course.title,
    descriptionAr: course.description, descriptionEn: (course as { descriptionEn?: string }).descriptionEn ?? "" })) {
    return NextResponse.json({ error: "العنوان والوصف بالعربية والإنجليزية مطلوبان للنشر" }, { status: 400 });
  }
  await updateCourse(id, { is_published: body.isPublished });
  return NextResponse.json({ ok: true, isPublished: body.isPublished });
}

/** تحديث دورة - للأدمن ومساعد الأدمن */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const { id } = await params;
  try {
    const parsed = parseLegacyCoursePayload(await request.json());
    if (!parsed.success) return NextResponse.json({ error: "بيانات الدورة غير صالحة" }, { status: 400 });
    const result = await autosaveCourse(id, parsed.data, session.user.id, session.user.role as UserRole, { publish: parsed.data.isPublished });
    if (!result.ok) return result;
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
    console.error("Course update failed:", error);
    return NextResponse.json({ error: "فشل حفظ الدورة" }, { status: 500 });
  }
}

/** جلب دورة كاملة للتعديل - للأدمن ومساعد الأدمن */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const { id } = await params;
  const data = await getCourseForEdit(id);
  if (!data?.course) {
    return NextResponse.json({ error: "الدورة غير موجودة" }, { status: 404 });
  }
  const c0 = data.course as { createdById?: string | null; created_by_id?: string | null };
  const createdBy = c0.createdById ?? c0.created_by_id ?? null;
  if (!canManageCourse(session.user.role, session.user.id, createdBy)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const c = data.course;
  const payload = {
    id: c.id,
    title: c.title,
    titleEn: c.title,
    titleAr: c.titleAr ?? c.title_ar,
    slug: c.slug,
    description: c.description,
    descriptionAr: c.description,
    descriptionEn: (c as { descriptionEn?: string | null; description_en?: string | null }).descriptionEn ?? (c as { description_en?: string | null }).description_en ?? "",
    shortDesc: c.shortDesc ?? c.short_desc,
    shortDescAr: c.shortDesc ?? c.short_desc ?? "",
    shortDescEn: (c as { shortDescEn?: string | null; short_desc_en?: string | null }).shortDescEn ?? (c as { short_desc_en?: string | null }).short_desc_en ?? "",
    imageUrl: c.imageUrl ?? c.image_url,
    price: Number(c.price ?? 0),
    isPublished: c.isPublished ?? c.is_published ?? true,
    maxQuizAttempts: c.maxQuizAttempts ?? c.max_quiz_attempts ?? null,
    ratingRequired: Boolean((c as { ratingRequired?: boolean; rating_required?: boolean }).ratingRequired ?? (c as { rating_required?: boolean }).rating_required ?? false),
    accessDays:
      typeof (c as { accessDays?: number | null }).accessDays === "number"
        ? (c as { accessDays: number }).accessDays
        : typeof (c as { access_days?: number | null }).access_days === "number"
          ? (c as { access_days: number }).access_days
          : null,
    publicCode:
      (c as { publicCode?: string | null; public_code?: string | null }).publicCode ??
      (c as { public_code?: string | null }).public_code ??
      null,
    certKind:
      (c as { certKind?: string | null; cert_kind?: string | null }).certKind ??
      (c as { cert_kind?: string | null }).cert_kind ??
      null,
    creditPoints: (() => {
      const raw =
        (c as { creditPoints?: unknown; credit_points?: unknown }).creditPoints ??
        (c as { credit_points?: unknown }).credit_points;
      const n = raw != null ? Number(raw) : NaN;
      return Number.isFinite(n) ? n : null;
    })(),
    creditCategory:
      (c as { creditCategory?: string | null; credit_category?: string | null }).creditCategory ??
      (c as { credit_category?: string | null }).credit_category ??
      null,
    categoryId: (c as { categoryId?: string | null }).categoryId ?? null,
    lessons: data.lessons.map((l) => ({
      id: l.id,
      title: l.title,
      titleAr: l.titleAr ?? l.title_ar,
      videoUrl: l.videoUrl ?? l.video_url,
      content: l.content,
      pdfUrl: l.pdfUrl ?? l.pdf_url,
      acceptsHomework: Boolean((l as { acceptsHomework?: boolean; accepts_homework?: boolean }).acceptsHomework ?? (l as { accepts_homework?: boolean }).accepts_homework ?? false),
      homeworkImageUrl: String((l as { homeworkImageUrl?: string | null; homework_image_url?: string | null }).homeworkImageUrl ?? (l as { homework_image_url?: string | null }).homework_image_url ?? ""),
    })),
    quizzes: data.quizzes.map((q) => ({
      id: q.id,
      title: q.title,
      timeLimitMinutes: (q as { timeLimitMinutes?: number | null }).timeLimitMinutes ?? null,
      questions: (q.questions ?? []).map((qt) => ({
        id: qt.id,
        type: qt.type,
        questionText: qt.questionText ?? qt.question_text,
        questionImageUrl: String((qt as { questionImageUrl?: string | null; question_image_url?: string | null }).questionImageUrl ?? (qt as { question_image_url?: string | null }).question_image_url ?? ""),
        options: (qt.options ?? []).map((o) => ({ text: o.text, isCorrect: o.isCorrect ?? o.is_correct })),
      })),
    })),
  };
  return NextResponse.json(payload);
}

/** حذف دورة - للأدمن ومساعد الأدمن. يحذف التسجيلات والحصص والاختبارات تلقائياً (Cascade) */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const { id } = await params;

  const course = await getCourseById(id);
  if (!course) {
    return NextResponse.json({ error: "الدورة غير موجودة" }, { status: 404 });
  }
  const createdByDel = (course as { createdById?: string | null; created_by_id?: string | null }).createdById ?? (course as { created_by_id?: string | null }).created_by_id ?? null;
  if (!canManageCourse(session.user.role, session.user.id, createdByDel)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  await deleteCourse(id);

  return NextResponse.json({ success: true });
}
