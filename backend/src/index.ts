/**
 * Trinity Attested Agent - value-causal witnesses + explicit promotion gate.
 * Fix: /api/attested/graph endpoint (advertised by loose binding, was missing).
 */
import express from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import { createHash, randomUUID } from "crypto";

const PORT = Number(process.env.PORT) || 4204;
const DATA = path.join(process.cwd(), "data");
for (const d of ["chambers", "attested", "drafts"]) fs.mkdirSync(path.join(DATA, d), { recursive: true });

function sha(s: string) { return createHash("sha256").update(s).digest("hex"); }
function readJSON<T>(rel: string, fb: T): T {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, rel), "utf8")); } catch { return fb; }
}
function writeJSON(rel: string, data: unknown) {
  const full = path.join(DATA, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(data, null, 2));
}
function ledger(entry: unknown) {
  fs.appendFileSync(path.join(DATA, "ledger.jsonl"), JSON.stringify({ ...(entry as object), ts: Date.now() }) + "\n");
}

interface Message { role: string; content: string; hash: string; }
interface Chamber {
  id: string; topic: string; messages: Message[]; draftClaim: string;
  evidenceHash: string; status: "draft" | "attested" | "refuted"; createdAt: number;
}
interface Witness {
  chamberId: string; claim: string; evidenceHash: string; signer: string;
  signedAt: number; witnessId: string; prevWitnessHash: string | null; witnessHash: string;
}
interface AttestedProgram {
  id: string; claim: string; chamberId: string; witness: Witness;
  refutations: { by: string; note: string; at: number }[]; status: "active" | "refuted"; createdAt: number;
}
interface QuorumAttest {
  chamberId: string; claim: string; requiredSigners: number;
  signers: { name: string; at: number }[]; status: "pending" | "sealed" | "expired"; createdAt: number;
}

const quorums: Record<string, QuorumAttest> = {};

function lastWitnessHash(): string | null {
  const files = fs.readdirSync(path.join(DATA, "attested")).filter((f) => f.endsWith(".json"));
  if (!files.length) return null;
  const latest = files.map((f) => readJSON<AttestedProgram | null>(`attested/${f}`, null)).filter(Boolean)
    .sort((a, b) => (b!.createdAt - a!.createdAt))[0];
  return latest?.witness.witnessHash ?? null;
}

function loadAllAttested(): AttestedProgram[] {
  const files = fs.readdirSync(path.join(DATA, "attested")).filter((f) => f.endsWith(".json"));
  return files.map((f) => readJSON<AttestedProgram | null>(`attested/${f}`, null)).filter(Boolean) as AttestedProgram[];
}

const app = express();
app.use(cors());
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ ok: true, system: "attested-agent", drafts: fs.readdirSync(path.join(DATA, "drafts")).length, attested: fs.readdirSync(path.join(DATA, "attested")).length });
});

app.post("/api/chamber/run", (req, res) => {
  const topic = (req.body?.topic as string) || "Value-causal completeness under concurrent proposals";
  const id = "ch-" + randomUUID().slice(0, 8);
  const lines = [
    { role: "researcher", content: `Evidence toward: ${topic}. Open: weakest link in the completeness claim?` },
    { role: "critic", content: `Challenge: state the empirical condition under which ${topic} fails.` },
    { role: "synthesizer", content: `Draft claim: ${topic} holds when next-refines is closed under the observed witness set.` },
  ];
  const messages: Message[] = lines.map((m) => ({ ...m, hash: sha(m.role + ":" + m.content) }));
  const evidenceHash = sha(messages.map((m) => m.hash).join("|"));
  const draftClaim = messages[2].content.replace(/^Draft claim:\s*/i, "");
  const chamber: Chamber = { id, topic, messages, draftClaim, evidenceHash, status: "draft", createdAt: Date.now() };
  writeJSON(`chambers/${id}.json`, chamber);
  writeJSON(`drafts/${id}.json`, chamber);
  ledger({ type: "chamber_draft", id, evidenceHash });
  res.json({ chamber, note: "Unsigned draft. POST /api/attest to promote." });
});

app.post("/api/attest", (req, res) => {
  const { chamberId, claim, signer } = req.body || {};
  if (!chamberId || !signer) return res.status(400).json({ error: "chamberId and signer required" });
  const chamber = readJSON<Chamber | null>(`chambers/${chamberId}.json`, null);
  if (!chamber) return res.status(404).json({ error: "chamber not found" });
  if (chamber.status === "attested") return res.status(400).json({ error: "already attested" });
  const finalClaim = (claim as string) || chamber.draftClaim;
  const prev = lastWitnessHash();
  const witnessId = "wit-" + randomUUID().slice(0, 8);
  const payload = [chamberId, finalClaim, chamber.evidenceHash, signer, String(Date.now()), prev || "genesis"].join("|");
  const witnessHash = sha(payload);
  const witness: Witness = { chamberId, claim: finalClaim, evidenceHash: chamber.evidenceHash, signer, signedAt: Date.now(), witnessId, prevWitnessHash: prev, witnessHash };
  const program: AttestedProgram = { id: "att-" + randomUUID().slice(0, 8), claim: finalClaim, chamberId, witness, refutations: [], status: "active", createdAt: Date.now() };
  chamber.status = "attested";
  writeJSON(`chambers/${chamberId}.json`, chamber);
  try { fs.unlinkSync(path.join(DATA, "drafts", `${chamberId}.json`)); } catch { /* ok */ }
  writeJSON(`attested/${program.id}.json`, program);
  ledger({ type: "attestation", programId: program.id, witnessId, witnessHash, signer, prev });
  res.json({ program, witness });
});

app.post("/api/refute", (req, res) => {
  const { programId, by, note } = req.body || {};
  if (!programId || !by || !note) return res.status(400).json({ error: "programId, by, note required" });
  const program = readJSON<AttestedProgram | null>(`attested/${programId}.json`, null);
  if (!program) return res.status(404).json({ error: "not found" });
  program.refutations.push({ by, note, at: Date.now() });
  program.status = "refuted";
  writeJSON(`attested/${programId}.json`, program);
  ledger({ type: "refutation", programId, by, note });
  res.json({ program });
});

app.get("/api/attested", (_req, res) => {
  res.json(loadAllAttested());
});

// FIX: attested graph — next-refines chain as nodes + edges (was advertised by loose binding but missing)
app.get("/api/attested/graph", (_req, res) => {
  const programs = loadAllAttested();
  const nodes = programs.map((p) => ({
    id: p.id,
    claim: p.claim.slice(0, 80),
    chamberId: p.chamberId,
    status: p.status,
    witnessId: p.witness.witnessId,
    witnessHash: p.witness.witnessHash,
    signer: p.witness.signer,
    refutationCount: p.refutations.length,
    createdAt: p.createdAt,
  }));
  const edges = programs
    .filter((p) => p.witness.prevWitnessHash)
    .map((p) => {
      const parent = programs.find((q) => q.witness.witnessHash === p.witness.prevWitnessHash);
      return { from: parent?.id ?? "genesis", to: p.id, kind: "next-refines" };
    });
  const active = programs.filter((p) => p.status === "active").length;
  const refuted = programs.filter((p) => p.status === "refuted").length;
  res.json({ nodes, edges, stats: { total: programs.length, active, refuted, chainDepth: edges.length + (programs.length > 0 ? 1 : 0) } });
});

app.get("/api/drafts", (_req, res) => {
  const files = fs.readdirSync(path.join(DATA, "drafts")).filter((f) => f.endsWith(".json"));
  res.json(files.map((f) => readJSON<Chamber | null>(`drafts/${f}`, null)).filter(Boolean));
});

app.get("/api/ledger", (_req, res) => {
  try {
    const raw = fs.readFileSync(path.join(DATA, "ledger.jsonl"), "utf8");
    res.json(raw.trim().split("\n").filter(Boolean).slice(-100).map((l) => JSON.parse(l)));
  } catch { res.json([]); }
});

app.post("/api/quorum/open", (req, res) => {
  const { chamberId, claim, requiredSigners = 2 } = req.body || {};
  if (!chamberId) return res.status(400).json({ error: "chamberId required" });
  const chamber = readJSON<Chamber | null>(`chambers/${chamberId}.json`, null);
  if (!chamber) return res.status(404).json({ error: "chamber not found" });
  const id = "quo-" + randomUUID().slice(0, 8);
  quorums[id] = { chamberId, claim: claim || chamber.draftClaim, requiredSigners: Math.max(2, Number(requiredSigners) || 2), signers: [], status: "pending", createdAt: Date.now() };
  ledger({ type: "quorum_open", quorumId: id, chamberId, required: quorums[id].requiredSigners });
  res.json({ quorumId: id, ...quorums[id] });
});

app.post("/api/quorum/:id/sign", (req, res) => {
  const q = quorums[req.params.id];
  if (!q) return res.status(404).json({ error: "quorum not found" });
  if (q.status !== "pending") return res.status(400).json({ error: q.status });
  const signer = String(req.body?.signer || "").trim();
  if (!signer) return res.status(400).json({ error: "signer required" });
  if (q.signers.some((s) => s.name === signer)) return res.status(400).json({ error: "already signed" });
  q.signers.push({ name: signer, at: Date.now() });
  ledger({ type: "quorum_sign", quorumId: req.params.id, signer });
  if (q.signers.length >= q.requiredSigners) {
    q.status = "sealed";
    const chamber = readJSON<Chamber | null>(`chambers/${q.chamberId}.json`, null);
    if (chamber && chamber.status !== "attested") {
      const prev = lastWitnessHash();
      const witnessId = "wit-" + randomUUID().slice(0, 8);
      const composite = q.signers.map((s) => s.name).join("+");
      const payload = [q.chamberId, q.claim, chamber.evidenceHash, composite, String(Date.now()), prev || "genesis"].join("|");
      const witnessHash = sha(payload);
      const witness: Witness = { chamberId: q.chamberId, claim: q.claim, evidenceHash: chamber.evidenceHash, signer: composite, signedAt: Date.now(), witnessId, prevWitnessHash: prev, witnessHash };
      const program: AttestedProgram = { id: "att-" + randomUUID().slice(0, 8), claim: q.claim, chamberId: q.chamberId, witness, refutations: [], status: "active", createdAt: Date.now() };
      chamber.status = "attested";
      writeJSON(`chambers/${q.chamberId}.json`, chamber);
      writeJSON(`attested/${program.id}.json`, program);
      ledger({ type: "quorum_sealed", quorumId: req.params.id, programId: program.id, witnessHash });
      return res.json({ quorum: q, program, witness });
    }
  }
  res.json({ quorum: q });
});

app.get("/api/quorum/:id", (req, res) => {
  const q = quorums[req.params.id];
  if (!q) return res.status(404).json({ error: "not found" });
  res.json(q);
});

app.post("/api/next-refines", (req, res) => {
  const { programId, refinedClaim, signer } = req.body || {};
  if (!programId || !refinedClaim || !signer) return res.status(400).json({ error: "programId, refinedClaim, signer required" });
  const parent = readJSON<AttestedProgram | null>(`attested/${programId}.json`, null);
  if (!parent || parent.status !== "active") return res.status(404).json({ error: "active attested program required" });
  if (refinedClaim.length < parent.claim.length * 0.8) return res.status(400).json({ error: "refined claim appears weaker/shorter than parent; next-refines expects tightening" });
  const prev = parent.witness.witnessHash;
  const witnessId = "wit-" + randomUUID().slice(0, 8);
  const payload = [parent.chamberId, refinedClaim, parent.witness.evidenceHash, signer, String(Date.now()), prev].join("|");
  const witnessHash = sha(payload);
  const child: AttestedProgram = {
    id: "att-" + randomUUID().slice(0, 8), claim: refinedClaim, chamberId: parent.chamberId,
    witness: { chamberId: parent.chamberId, claim: refinedClaim, evidenceHash: parent.witness.evidenceHash, signer, signedAt: Date.now(), witnessId, prevWitnessHash: prev, witnessHash },
    refutations: [], status: "active", createdAt: Date.now(),
  };
  writeJSON(`attested/${child.id}.json`, child);
  ledger({ type: "next_refines", parentId: programId, childId: child.id, witnessHash });
  res.json({ parent: programId, child, note: "Chain extended. Not a formal proof - a signed tightening." });
});

app.post("/api/quorum/threshold-preview", (req, res) => {
  const required = Math.max(2, Number(req.body?.requiredSigners) || 2);
  const signers = Array.isArray(req.body?.signers) ? req.body.signers.map(String) : [];
  res.json({ required, provided: signers.length, wouldSeal: signers.length >= required, shortfall: Math.max(0, required - signers.length) });
});

app.listen(PORT, () => console.log(`Trinity Attested Agent on :${PORT}`));
