import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  getCourseForEdit,
  getLatestDraftCourseForCreator,
} from "@/lib/db";

import { createHash } from "node:crypto";
import { autosaveCourse } from "@/lib/course-autosave";
import { getCourseById } from "@/lib/db";
import type { UserRole } from "@/lib/types";

function canManageCourses(role: string | undefined): boolean {
  return role === "ADMIN" || role === "ASSISTANT_ADMIN" || role === "TEACHER";
}

/** GET latest draft for current user. POST create a course with its initial content atomically. */
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session || !canManageCourses(session.user.role)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const draft = await getLatestDraftCourseForCreator(session.user.id);
  if (!draft) {
    return NextResponse.json({ draft: null });
  }

  const data = await getCourseForEdit(String(draft.id));
  if (!data?.course) {
    return NextResponse.json({ draft: null });
  }

  return NextResponse.json({ draft: { id: String(draft.id), ...data } });
}

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || !canManageCourses(session.user.role)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  try {
    const body = await request.json();
    if (!body || typeof body.creationKey !== "string" || !/^[a-f0-9-]{36}$/i.test(body.creationKey)) {
      return NextResponse.json({ error: "طلب إنشاء غير صالح" }, { status: 400 });
    }
    const id = "c" + createHash("sha256").update(session.user.id + ":" + body.creationKey).digest("hex").slice(0, 22);
    // Retrying a request whose response was lost returns the same course.
    const existing = await getCourseById(id);
    return await autosaveCourse(id, body.payload, session.user.id, session.user.role as UserRole, {
      publish: request.nextUrl.searchParams.get("publish") === "1" ? true : undefined,
      ...(!existing && { creation: { userId: session.user.id, slug: "draft-" + id } }),
    });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
    console.error("Create course failed:", error);
    return NextResponse.json({ error: "فشل حفظ الدورة، حاول مرة أخرى" }, { status: 500 });
  }
}
