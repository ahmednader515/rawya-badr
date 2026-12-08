"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CourseAutosaveBody } from "@/lib/course-content-save";
import { hasCourseContent } from "@/lib/course-save-validation";
import { CourseSaveClient } from "@/lib/course-save-client";

export type AutosaveStatus = "idle" | "saving" | "saved" | "error";

export function useCourseAutosave({ courseId: initialCourseId, getPayload, enabled = true, debounceMs = 1500 }: {
  courseId?: string | null;
  getPayload: () => CourseAutosaveBody;
  enabled?: boolean;
  debounceMs?: number;
}) {
  const [courseId, setCourseId] = useState(initialCourseId ?? null);
  const [status, setStatus] = useState<AutosaveStatus>("idle");
  const clientRef = useRef<CourseSaveClient | null>(null);
  if (!clientRef.current) clientRef.current = new CourseSaveClient(initialCourseId ?? null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const getPayloadRef = useRef(getPayload);
  getPayloadRef.current = getPayload;
  const baseline = useRef(JSON.stringify(getPayload()));
  const mounted = useRef(true);
  const pending = useRef(0);

  const saveNow = useCallback(async (options?: { publish?: boolean; payload?: CourseAutosaveBody }) => {
    if (!enabled) return null;
    if (timerRef.current) clearTimeout(timerRef.current);
    const payload = options?.payload ?? getPayloadRef.current();
    if (!pending.current && !options?.publish && JSON.stringify(payload) === baseline.current) return clientRef.current!.courseId;
    if (!pending.current && !clientRef.current!.courseId && !hasCourseContent(payload)) return null;
    pending.current++;
    if (mounted.current) setStatus("saving");
    try {
      const id = await clientRef.current!.save({ ...options, payload });
      baseline.current = JSON.stringify(payload);
      if (mounted.current) {
        setCourseId(id);
        if (pending.current === 1) setStatus("saved");
      }
      return id;
    } catch (error) {
      if (mounted.current) setStatus("error");
      console.error("Course save failed:", error);
      return null;
    } finally {
      pending.current--;
    }
  }, [enabled]);

  const scheduleSave = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!enabled || (!pending.current && JSON.stringify(getPayloadRef.current()) === baseline.current)) return;
    if (!pending.current && !clientRef.current!.courseId && !hasCourseContent(getPayloadRef.current())) return;
    if (!pending.current && mounted.current) setStatus("idle");
    timerRef.current = setTimeout(() => { void saveNow(); }, debounceMs);
  }, [debounceMs, enabled, saveNow]);

  useEffect(() => {
    mounted.current = true;
    const warnUnsaved = (event: BeforeUnloadEvent) => {
      if (pending.current || JSON.stringify(getPayloadRef.current()) !== baseline.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", warnUnsaved);
    return () => {
      mounted.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      window.removeEventListener("beforeunload", warnUnsaved);
      // Client-side navigation must not discard the last edits waiting on debounce.
      if (JSON.stringify(getPayloadRef.current()) !== baseline.current) void saveNow();
    };
  }, [saveNow]);

  return { courseId, status, scheduleSave, saveNow };
}
