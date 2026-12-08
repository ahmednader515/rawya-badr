import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { autosaveCourse } from "@/lib/course-autosave";
import type { CourseAutosaveBody } from "@/lib/course-content-save";
import type { UserRole } from "@/lib/types";

function canManageCourses(role: string | undefined): boolean {
  return role === "ADMIN" || role === "ASSISTANT_ADMIN" || role === "TEACHER";
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getServerSession(authOptions);
  if (!session || !canManageCourses(session.user.role)) {
    return NextResponse.json({ error: "غير مصرح" }, { status: 403 });
  }

  const { id } = await params;
  let body: CourseAutosaveBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "طلب غير صالح" }, { status: 400 });
  }

  const flag = request.nextUrl.searchParams.get("publish");
  const publish = flag === "1" ? true : flag === "0" ? false : undefined;
  try {
    return await autosaveCourse(id, body, session.user.id, session.user.role as UserRole, { publish });
  } catch (error) {
    console.error("Course save failed:", error);
    return NextResponse.json({ error: "فشل حفظ الدورة، حاول مرة أخرى" }, { status: 500 });
  }
}
