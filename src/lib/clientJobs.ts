type JobResponse<T> = {
  jobId?: string;
  status?: "queued" | "running" | "complete" | "failed";
  progress?: number;
  stage?: string;
  result?: T;
  error?: string;
};

const POLL_INTERVAL_MS = 1_200;
const MAX_WAIT_MS = 15 * 60 * 1_000;

export async function submitAndWaitForJob<T>(
  endpoint: string,
  body: Record<string, unknown>,
  onProgress?: (progress: number, stage: string) => void,
): Promise<T> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const submitted = await response.json() as JobResponse<T>;
  if (!response.ok) throw new Error(submitted.error ?? "Unable to submit background job.");
  if (!submitted.jobId) {
    if (submitted.result !== undefined) return submitted.result;
    throw new Error("The server did not return a job ID.");
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < MAX_WAIT_MS) {
    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
    const statusResponse = await fetch(`/api/jobs/${encodeURIComponent(submitted.jobId)}`, { cache: "no-store" });
    const status = await statusResponse.json() as JobResponse<T>;
    if (!statusResponse.ok) throw new Error(status.error ?? "Unable to retrieve background job status.");
    onProgress?.(status.progress ?? 0, status.stage ?? "Working");
    if (status.status === "complete") return status.result as T;
    if (status.status === "failed") throw new Error(status.error ?? "Background job failed.");
  }
  throw new Error("This operation is taking longer than expected. Check your scan history before submitting it again.");
}
