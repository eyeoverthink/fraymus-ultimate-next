// npm run eval:retrieval -- [--ollama http://127.0.0.1:11434] [--qdrant http://127.0.0.1:6333]
//                           [--tolerance 0.01] [--report out.json] [--ablate]
//
// Step 8's live check. Ingests the frozen eval corpus with the real embedding model
// (nomic-embed-text:v1.5, pulled into Ollama beforehand), runs the 99 core golden questions
// through the ported search and compares the result with the baseline the original saved for the
// same corpus fingerprint. Exits 1 when any metric is worse than the baseline by more than the
// tolerance (0.01 by default, the plan's "within 1%"), or when a chunk from outside the eval
// collection turned up.
//
// The vector store is an in-memory one unless --qdrant is given; with Qdrant only points tagged
// __nomad_eval__ are written or deleted. Ollama and Qdrant are reached on this machine or the
// local network only.

import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { safeFetch } from '../packages/gateway/src/net.ts';
import { compareReports } from '../packages/knowledge/src/eval/report.ts';
import { corpusFingerprint, ingestCorpus, loadBaseline, loadGoldens, retrievalReport, runRetrieval } from '../packages/knowledge/src/eval/run.ts';
import { KnowledgeBase, MemoryVectorStore, type VectorStore } from '../packages/knowledge/src/retrieval.ts';
import { ollamaEmbedder, QdrantVectorStore } from '../packages/knowledge/src/stores.ts';

const { values } = parseArgs({
  options: {
    ollama: { type: 'string', default: process.env.FRAYMUS_OLLAMA_URL ?? 'http://127.0.0.1:11434' },
    qdrant: { type: 'string' },
    tolerance: { type: 'string', default: '0.01' },
    report: { type: 'string' },
    ablate: { type: 'boolean', default: false },
  },
});

const fetchLan = safeFetch({ network: 'lan' });
const store: VectorStore = values.qdrant ? new QdrantVectorStore({ url: values.qdrant, fetch: fetchLan }) : new MemoryVectorStore();
const kb = new KnowledgeBase({ store, embed: ollamaEmbedder(values.ollama!, fetchLan) });
const fingerprint = corpusFingerprint();
const baseline = loadBaseline(fingerprint);
console.log(`corpus fingerprint ${fingerprint}${baseline ? ' (a saved baseline matches)' : ' (no saved baseline for it)'}`);

const t0 = Date.now();
let ingest: Awaited<ReturnType<typeof ingestCorpus>>;
try {
  ingest = await ingestCorpus(kb);
} catch (e) {
  console.error(`Could not embed the corpus: ${e instanceof Error ? e.message : e}`);
  console.error(`Is Ollama running at ${values.ollama}, with the model pulled (ollama pull nomic-embed-text:v1.5)?`);
  process.exit(2);
}
console.log(`ingested ${ingest.documents} documents as ${ingest.chunks} chunks in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

const result = await runRetrieval(kb, loadGoldens(), { ablate: values.ablate });
const report = retrievalReport(result, fingerprint);
if (values.report) writeFileSync(values.report, JSON.stringify(report, null, 2) + '\n');

const fmt = (v: number | null | undefined) => (v === null || v === undefined ? '  n/a ' : v.toFixed(4));
let failed = false;
if (result.unresolvedChunks > 0) {
  console.error(`${result.unresolvedChunks} chunk(s) came from outside the eval corpus: the run is not measuring the right thing.`);
  failed = true;
}
if (!baseline) {
  for (const [k, v] of Object.entries(report.metrics)) console.log(`${k.padEnd(24)} ${fmt(v)}`);
  console.log('No baseline to compare with.');
} else {
  const cmp = compareReports(baseline, report, Number(values.tolerance));
  console.log(`metric                   baseline  this run`);
  for (const d of cmp.deltas) {
    const flag = cmp.regressions.includes(d) ? '  WORSE' : '';
    console.log(`${d.metric.padEnd(24)} ${fmt(d.baseline)}    ${fmt(d.current)}${flag}`);
  }
  if (!cmp.comparable) {
    console.error(cmp.incomparableReason);
    failed = true;
  } else if (cmp.regressions.length) {
    console.error(`${cmp.regressions.length} metric(s) worse than the baseline by more than ${values.tolerance}.`);
    failed = true;
  } else {
    console.log(`Every metric is within ${values.tolerance} of the baseline or better.`);
  }
}
process.exit(failed ? 1 : 0);
