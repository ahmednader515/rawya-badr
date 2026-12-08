import type { CourseAutosaveBody } from "./course-content-save";

export type CourseSaveOptions = { publish?: boolean; payload: CourseAutosaveBody };

/** Serialize saves so publishing waits for autosave and edits are never dropped. */
export class CourseSaveClient {
  private tail: Promise<unknown> = Promise.resolve();
  private lastSaved = "";
  private published = false;
  private readonly creationKey = crypto.randomUUID();

  constructor(public courseId: string | null, private readonly request: typeof fetch = fetch) {}

  save(options: CourseSaveOptions): Promise<string | null> {
    const payload = structuredClone(options.payload);
    const task = this.tail.then(async () => {
      if (this.published && !options.publish) return this.courseId;
      if (options.publish) payload.isPublished = true;
      const serialized = JSON.stringify(payload);
      if (serialized === this.lastSaved && !options.publish) return this.courseId;
      const creating = !this.courseId;
      const res = await this.request(creating
        ? `/api/dashboard/courses/draft${options.publish === undefined ? "" : `?publish=${options.publish ? "1" : "0"}`}`
        : `/api/dashboard/courses/${encodeURIComponent(this.courseId!)}/autosave${options.publish === undefined ? "" : `?publish=${options.publish ? "1" : "0"}`}`, {
        method: creating ? "POST" : "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(creating ? { creationKey: this.creationKey, payload } : payload),
      });
      const data = await res.json() as { id?: string; error?: string };
      if (!res.ok || !data.id) throw new Error(data.error || "Course save failed");
      this.courseId = data.id;
      this.lastSaved = serialized;
      if (options.publish) this.published = true;
      return data.id;
    });
    this.tail = task.catch(() => {});
    return task;
  }
}
