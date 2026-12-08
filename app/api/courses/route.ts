import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getCoursesPublished, courseExistsBySlug } from "@/lib/db";
import { randomBytes } from "node:crypto";
import { autosaveCourse } from "@/lib/course-autosave";
import { parseLegacyCoursePayload } from "@/lib/course-save-validation";
import type { UserRole } from "@/lib/types";

export async function GET() {
  try {
    const courses = await getCoursesPublished(true);
    return NextResponse.json(courses);
  } catch (error) {
    console.error("API courses:", error);
    return NextResponse.json(
      { error: "فشل جلب الدورات" },
      { status: 500 }
    );
  }
}

/** Legacy creation endpoint, sharing the atomic editor save path. */
export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || !["ADMIN", "ASSISTANT_ADMIN", "TEACHER"].includes(session.user.role)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }
  try {
    const body = await request.json();
    const slug = typeof body?.slug === "string" ? body.slug.trim() : "";
    const parsed = parseLegacyCoursePayload(body);
    if (!slug || !parsed.success) return NextResponse.json({ error: "بيانات الدورة غير صالحة" }, { status: 400 });
    if (await courseExistsBySlug(slug)) return NextResponse.json({ error: "رابط الدورة مستخدم مسبقاً" }, { status: 400 });
    const id = "c" + randomBytes(11).toString("hex");
    const result = await autosaveCourse(id, parsed.data, session.user.id, session.user.role as UserRole, {
      publish: true, creation: { userId: session.user.id, slug },
    });
    if (!result.ok) return result;
    return NextResponse.json({ id, title: parsed.data.titleEn, slug });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
    console.error("Create course failed:", error);
    return NextResponse.json({ error: "فشل إنشاء الدورة" }, { status: 500 });
  }
}
