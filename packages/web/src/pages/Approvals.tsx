import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { Page, Problem, short } from '../ui.tsx';
import { play } from '../look/fraymus.js';

type Step = { id: string; tool: string; status: string; risk: 'low' | 'high'; reason: string; expires?: number; result?: { ok: boolean; summary: string } };
type Job = { id: string; project: string; text: string; tool: string; profile: string; mode: string; status: string; steps: Step[]; created: number };
type Receipt = { seq: number; type: string; what: string; who: string; at: string; hash: string };

function Receipts({ job }: { job: Job }) {
  const [r, setR] = useState<{ verified: boolean; receipts: Receipt[] } | null>(null);
  useEffect(() => {
    api<{ verified: boolean; receipts: Receipt[] }>('GET', `/api/agent/projects/${job.project}/jobs/${job.id}/receipts`)
      .then(setR)
      .catch(() => setR({ verified: false, receipts: [] }));
  }, [job.id, job.project, job.status]);
  if (!r) return <p className="muted">Reading receipts…</p>;
  return (
    <div className={r.verified ? 'f-slip receipts' : 'f-slip out receipts'} aria-label={`Receipts for job ${job.id.slice(0, 8)}`}>
      <b><span>Receipts</span><span>{r.receipts.length}</span></b>
      <hr />
      <p>{r.verified ? 'Signed chain verified' : 'The chain does NOT verify'}</p>
      <ol>
        {r.receipts.map((x) => (
          <li key={x.seq}>
            <code>#{x.seq}</code> <strong>{x.type}</strong> {x.what.replace(`job ${job.id} `, '')} <span className="muted">· {x.who} · {short(x.hash)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function Approvals() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function refresh() {
    try {
      const { projects } = await api<{ projects: Array<{ id: string }> }>('GET', '/api/agent/projects');
      const all: Job[] = [];
      for (const p of projects) all.push(...(await api<{ jobs: Job[] }>('GET', `/api/agent/projects/${p.id}/jobs`)).jobs);
      all.sort((a, b) => Number(b.status === 'approval') - Number(a.status === 'approval') || b.created - a.created);
      setJobs(all);
    } catch (e) {
      setError(e);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);

  async function decide(job: Job, step: Step, approve: boolean) {
    setError(null);
    try {
      await api('POST', `/api/agent/projects/${job.project}/jobs/${job.id}/decide`, { step: step.id, approve });
      await refresh();
    } catch (e) {
      setError(e);
    }
  }

  const waiting = jobs?.filter((j) => j.status === 'approval') ?? [];
  return (
    <Page title="Approvals" lead="Agent actions that wait for you, and what each job did, with its signed receipts.">
      <Problem error={error} />
      {jobs === null ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <p data-testid="waiting-count">{waiting.length ? `${waiting.length} waiting for your decision.` : 'Nothing waits for you.'}</p>
          <ul className="list" aria-label="Jobs">
            {jobs.map((job) => {
              const step = job.steps.find((s) => s.status === 'approval');
              return (
                <li key={job.id} className={step ? 'f-ticket job' : 'f-ticket next job'} data-testid={`job-${job.id}`}>
                  <div className="row-main">
                    <b>{job.tool || job.text.slice(0, 80)}</b>
                    <em>
                      {job.status} · {job.profile}/{job.mode} · job {job.id.slice(0, 8)}
                    </em>
                  </div>
                  {step && (
                    <div className="held">
                      <p>
                        <strong>{step.tool}</strong> waits: {step.reason} <span className={`risk ${step.risk}`}>{step.risk} risk</span>
                        {step.expires ? <span className="muted"> · expires {new Date(step.expires).toLocaleTimeString()}</span> : null}
                      </p>
                      <div className="row-actions">
                        <button className="f-btn" onClick={() => (void play('money').catch(() => undefined), void decide(job, step, true))}>
                          Approve
                        </button>
                        <button className="f-btn plain stop" onClick={() => decide(job, step, false)}>
                          Deny
                        </button>
                      </div>
                    </div>
                  )}
                  <details open={!!step}>
                    <summary>Receipts</summary>
                    <Receipts job={job} />
                  </details>
                </li>
              );
            })}
          </ul>
          {!jobs.length && <p className="muted">No agent jobs yet.</p>}
        </>
      )}
    </Page>
  );
}
