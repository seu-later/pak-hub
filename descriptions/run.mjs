import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const endpoint = "https://pak-hub-descriptions.seuiso.workers.dev/";
const token = process.env.PAK_DESCRIPTION_TOKEN;
delete process.env.PAK_DESCRIPTION_TOKEN;

async function request(body) {
  const response = await fetch(endpoint, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error(`Description service returned ${response.status}`);
  return response.json();
}

function selectFacts(decoded) {
  const rank = line => /damage|ammo|cooldown|speed|duration|multiplier|gravity|collision|recoil|spread|cost|enabled|toggle| calls /i.test(line) ? 0
    : /Default__/.test(line) ? 1 : 2;
  const facts = [];
  for (const fact of [...new Set(decoded)].sort((a, b) => rank(a) - rank(b))) {
    if (/VariableGuid|SimpleConstructionScript|ComponentTemplate|DefaultSceneRoot|UberGraphFrame/i.test(fact)) continue;
    const line = fact.replace(/[\x00-\x1f]/g, " ").slice(0, 340);
    if (Buffer.byteLength(JSON.stringify([...facts, line])) > 6000) break;
    facts.push(line);
  }
  return facts;
}

async function inspect(key) {
  if (!/^[a-f0-9]{64}\.(pak|zip)$/.test(key)) throw new Error("Invalid archive key");
  const hash = key.slice(0, 64);
  let bytes;
  try {
    const response = await fetch("https://pak-hub.pages.dev/api/dump-file/" + key, { signal: AbortSignal.timeout(90000) });
    if (!response.ok) throw new Error(`Archive download returned ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error("Archive digest mismatch");
  } catch (error) {
    await request({ hash, retry: true });
    throw error;
  }

  const directory = mkdtempSync(join(tmpdir(), "pak-"));
  try {
    const file = join(directory, key);
    writeFileSync(file, bytes, { mode: 0o644 });
    execFileSync("bash", ["descriptions/build.sh"], { stdio: "inherit" });
    const input = "/input." + key.split(".").pop();
    let output;
    try {
      output = execFileSync("docker", [
        "run", "--rm", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
        "--tmpfs=/tmp:size=256m,noexec", "--memory=2g", "--pids-limit=128", "-v", file + ":" + input + ":ro",
        "pak-inspector", input,
      ], { timeout: 120000, maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    } catch (error) {
      if (error.status !== 1 && !error.killed && error.status !== 137) throw error;
      console.warn("Parser could not decode this archive within its limits.");
      output = "[]";
    }
    const facts = selectFacts(JSON.parse(output));
    const result = await request({ hash, facts });
    console.log(`Inspected ${hash}: ${facts.length} facts, ${result.status}`);
  } finally {
    rmSync(directory, { recursive: true });
  }
}

if (!token) throw new Error("Missing description service token");
const { key } = await request({});
if (key) await inspect(key);
else console.log("No pending descriptions within today's allowance.");
