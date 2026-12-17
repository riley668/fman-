import { useStore } from "../store";
import { formatSize } from "../lib/format";
import type { JobStatus } from "../lib/types";

function percent(job: JobStatus): number {
  if (job.bytes_total > 0) return Math.min(100, (job.bytes_done / job.bytes_total) * 100);
  if (job.total > 0) return Math.min(100, (job.done / job.total) * 100);
  return 0;
}

function JobCard({ job }: { job: JobStatus }) {
  const cancelJob = useStore((s) => s.cancelJob);
  const dismissJob = useStore((s) => s.dismissJob);
  const running = job.phase === "running";
  const pct = percent(job);
  const verb = job.kind === "move" ? "Moving" : "Copying";
  const title = running
    ? `${verb} ${job.total} item${job.total === 1 ? "" : "s"}`
    : job.phase === "done"
      ? `${job.kind === "move" ? "Moved" : "Copied"} ${job.copied} item${job.copied === 1 ? "" : "s"}`
      : job.phase === "cancelled"
        ? "Stopped"
        : "Couldn’t finish";

  return (
    <div className={`job-card${running ? "" : ` ${job.phase}`}`} role="status" aria-live="polite">
      <div className="job-head">
        <span className="job-title">{title}</span>
        {running ? (
          <button className="job-btn" onClick={() => void cancelJob(job.id)} title="Stop">
            ✕
          </button>
        ) : (
          <button className="job-btn" onClick={() => dismissJob(job.id)} title="Dismiss">
            ✕
          </button>
        )}
      </div>
      <div className="job-bar" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </div>
      <div className="job-meta">
        {running ? (
          <>
            <span className="job-name" title={job.current}>
              {job.current || "Preparing…"}
            </span>
            <span className="job-count">
              {job.done}/{job.total}
              {job.bytes_total > 0
                ? ` · ${formatSize(job.bytes_done)} of ${formatSize(job.bytes_total)}`
                : ""}
            </span>
          </>
        ) : job.error ? (
          <span className="job-name">{job.error}</span>
        ) : (
          <span className="job-count">
            {job.skipped ? `${job.skipped} skipped` : ""}
            {job.skipped && job.replaced ? " · " : ""}
            {job.replaced ? `${job.replaced} replaced` : ""}
            {!job.skipped && !job.replaced ? "Finished" : ""}
          </span>
        )}
      </div>
    </div>
  );
}

/** Bottom-left stack of running and recently finished transfers. */
export function ProgressCenter() {
  const jobs = useStore((s) => s.jobs);
  if (!jobs.length) return null;
  return (
    <div className="progress-center">
      {jobs.slice(-4).map((job) => (
        <JobCard key={job.id} job={job} />
      ))}
    </div>
  );
}
