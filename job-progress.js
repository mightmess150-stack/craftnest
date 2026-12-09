/**
 * Progress strip for a software job: the stage, a bar the row's `progress`
 * fills and, while a modpack pulls its files, how many have landed.
 *
 * The one strip every install draws: plugin, mod, datapack and modpack
 * modals, the Bedrock pack import, the Software tab's running change and the
 * full-page wait. A job that is queued or waiting has no length to show yet
 * and sweeps instead; a finished one sits full, a failed one stops where it
 * was.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import {
  isJobSuccess,
  isJobTerminal,
  jobFileCounts,
  jobPercent,
  jobStageName,
} from '../lib/software-jobs.js';

const html = htm.bind(h);

export function JobProgress({ job, class: className = '' }) {
  const tt = useT('server');
  if (!job) return null;
  const stage = jobStageName(job);
  const percent = jobPercent(job);
  const terminal = isJobTerminal(job);
  const failed = terminal && !isJobSuccess(job);
  const indeterminate = !terminal && percent === 0;
  const counts = jobFileCounts(job);
  const files = counts
    ? tt('softwareJobs.filesProgress', { done: counts.done.toLocaleString(), total: counts.total.toLocaleString() })
    : '';
  const notes = [files, job.stale ? tt('softwareJobs.reconnecting') : ''].filter(Boolean);
  const tone = failed ? 'is-failed' : (terminal ? 'is-done' : 'is-active');
  return html`
    <div class=${`mcsh-job-progress mcsh-job-progress--bar ${tone} ${className}`.trim()} role="status" aria-live="polite">
      <div class="mcsh-job-progress-head">
        <span class="mcsh-job-progress-stage">${stage}</span>
        ${!failed && html`<span class="mcsh-job-progress-pct">${percent}%</span>`}
      </div>
      <div
        class=${`mcsh-job-progress-track${indeterminate ? ' is-indeterminate' : ''}`}
        role="progressbar"
        aria-label=${stage}
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow=${indeterminate ? null : percent}
        aria-valuetext=${`${percent}%${files ? `, ${files}` : ''}`}
      >
        <span class="mcsh-job-progress-fill" style=${indeterminate ? null : `width:${percent}%`}></span>
      </div>
      ${notes.length > 0 && html`<div class="mcsh-job-progress-note">${notes.join(' · ')}</div>`}
    </div>
  `;
}
