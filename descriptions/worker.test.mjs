import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "./worker.js";

function setup() {
  const db = new DatabaseSync(":memory:");
  for (const file of ["0001_initial", "0002_import_state", "0003_discord_posts", "0004_dump", "0005_dump_credits", "0006_dump_descriptions"]) {
    db.exec(readFileSync(new URL(`../migrations/${file}.sql`, import.meta.url), "utf8"));
  }
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const DB = { prepare(sql) {
    const stmt = db.prepare(sql);
    return { bind: (...args) => ({
      first: () => stmt.get(...args),
      all: () => ({ results: stmt.all(...args) }),
      run: () => ({ meta: { changes: stmt.run(...args).changes } }),
    }) };
  }};
  const hash = "a".repeat(64);
  db.prepare(`INSERT INTO dump_files(id, base_key, base_name, filename, sha256, r2_key, source_guild)
    VALUES (1400,'test','Test','Test.pak',?,?,'878318716801155233')`).run(hash, hash + ".pak");
  db.exec("INSERT INTO dump_descriptions(base_key,description) VALUES ('test','Adds custom assets for Test.')");
  const description = () => db.prepare("SELECT description FROM dump_descriptions WHERE base_key='test'").get().description;
  const env = { DB, TOKEN: "token", AI: { run: async () => ({ response: JSON.stringify({
    description: "Adjusts grenade impact damage.", evidence: "Grenade.Default Damage=20",
  }) }) } };
  const call = async (body, token = "token") => worker.fetch(new Request("https://example.com/", {
    method: "POST", headers: { Authorization: "Bearer " + token }, body: JSON.stringify(body),
  }), env);
  return { db, env, call, hash, description };
}

test("only authenticated jobs can inspect new placeholders and publish once per hash", async () => {
  const { call, hash, description } = setup();
  assert.equal((await call({}, "wrong")).status, 401);
  assert.equal((await (await call({})).json()).key, hash + ".pak");
  const result = await call({ hash, facts: ["Grenade.Default Damage=20"] });
  assert.equal(result.status, 200);
  assert.equal(description(), "Adjusts grenade impact damage.");
  assert.deepEqual(await (await call({})).json(), {});
});

test("reviewed descriptions survive a race with generation", async () => {
  const { call, hash, db, env, description } = setup();
  const run = env.AI.run;
  env.AI.run = () => {
    db.exec("UPDATE dump_descriptions SET description='Reviewed.' WHERE base_key='test'");
    return run();
  };
  await call({ hash, facts: ["Grenade.Default Damage=20"] });
  assert.equal(description(), "Reviewed.");
});

test("no AI call without decoded evidence and no unsupported output", async () => {
  for (const facts of [[], ["Grenade.Default Damage=10"]]) {
    const { call, hash, description, env } = setup();
    if (!facts.length) env.AI.run = () => assert.fail("No evidence");
    await call({ hash, facts });
    assert.equal(description(), "Adds custom assets for Test.");
  }
});

test("AI outages keep the original text and defer work", async () => {
  const { call, hash, description, env, db } = setup();
  env.AI.run = () => { throw new Error("quota"); };
  await call({ hash, facts: ["Grenade.Default Damage=20"] });
  assert.equal(description(), "Adds custom assets for Test.");
  assert.deepEqual(await (await call({})).json(), {});
  db.exec("UPDATE pak_analysis SET retry_at=0");
  assert.equal((await (await call({})).json()).key, hash + ".pak");
});

test("budget stops at eight and automatically reopens on the next UTC day", async () => {
  const { db, call, hash } = setup();
  db.exec("INSERT INTO pak_analysis_budget VALUES(date('now'),8)");
  assert.deepEqual(await (await call({})).json(), {});
  db.exec("UPDATE pak_analysis_budget SET day=date('now','-1 day')");
  assert.equal((await (await call({})).json()).key, hash + ".pak");
});

test("a newer version is processed but human text and private sources are protected", async () => {
  const { db, call, hash } = setup();
  await call({ hash, facts: ["Grenade.Default Damage=20"] });
  const next = "b".repeat(64);
  db.prepare(`INSERT INTO dump_files(id,base_key,base_name,filename,sha256,r2_key,source_guild)
    VALUES(1401,'test','Test','Test2.pak',?,?,'private')`).run(next, next + ".pak");
  assert.deepEqual(await (await call({})).json(), {});
  db.exec("UPDATE dump_files SET source_guild='878318716801155233' WHERE id=1401");
  assert.equal((await (await call({})).json()).key, next + ".pak");
  db.exec("UPDATE dump_descriptions SET description='Human edit.' WHERE base_key='test'");
  assert.deepEqual(await (await call({})).json(), {});
});

test("a public attachment uses its own post and excludes unrelated or private thread text", async () => {
  const { db, env, call, hash } = setup();
  db.exec(`
    INSERT INTO mods(id, slug, name, root_message_url, root_post_content)
      VALUES (1, 'test', 'Test', 'https://discord.com/channels/999/1/2', 'private root');
    INSERT INTO releases(id, mod_id, source_channel_id, source_message_id, source_message_url, post_content)
      VALUES (1, 1, '1', '2', 'https://discord.com/channels/878318716801155233/1/2', 'public details');
    INSERT INTO pak_files(release_id,original_filename,size_bytes,sha256,github_asset_id,github_tag,download_url)
      VALUES (1,'Test.pak',42,'${hash}','1','test','https://example.com/file');
  `);
  let context;
  env.AI.run = (_, input) => {
    context = JSON.parse(input.messages[1].content).context;
    return { response: "{}" };
  };
  await call({ hash, facts: ["Grenade.Default Damage=20"] });
  assert.equal(context, "public details");
  db.exec(`DELETE FROM pak_analysis;
    UPDATE mods SET root_message_url='https://discord.com/channels/878318716801155233/1/3',
      root_post_content='another mod in the same thread';`);
  await call({ hash, facts: ["Grenade.Default Damage=20"] });
  assert.equal(context, "public details");
  db.exec("DELETE FROM pak_analysis; UPDATE releases SET post_content='';");
  await call({ hash, facts: ["Grenade.Default Damage=20"] });
  assert.equal(context, "another mod in the same thread");
  db.exec("DELETE FROM pak_analysis; UPDATE mods SET root_message_url='https://discord.com/channels/999/1/2';");
  await call({ hash, facts: ["Grenade.Default Damage=20"] });
  assert.equal(context, "");
});

test("temporarily unavailable downloads yield the queue without using AI", async () => {
  const { db, call, hash } = setup();
  const response = await call({ hash, retry: true });
  assert.equal(response.status, 200);
  assert.deepEqual(await (await call({})).json(), {});
  assert.equal(db.prepare("SELECT count(*) AS n FROM pak_analysis_budget").get().n, 0);
  db.exec("UPDATE pak_analysis SET retry_at=0");
  assert.equal((await (await call({})).json()).key, hash + ".pak");
});

test("structured Workers AI responses require an exact decoded excerpt", async () => {
  const { call, hash, env, description } = setup();
  env.AI.run = async () => ({ response: {
    description: "Adjusts the blast radius of the grenade launcher.",
    evidence: "PRJ_GrenadeLauncher.Damage_GEN_VARIABLE DamageRadius=350.0",
  } });
  await call({ hash, facts: ["PRJ_GrenadeLauncher.Damage_GEN_VARIABLE DamageRadius=350.0"] });
  assert.equal(description(), "Adjusts the blast radius of the grenade launcher.");
});

test("the model must choose one supplied fact or abstain", async () => {
  const { call, hash, env, description } = setup();
  const facts = ["Grenade.Default Damage=20", "Grenade.Default Radius=30"];
  let schema;
  env.AI.run = async (_, options) => {
    schema = options.guided_json;
    return { response: { description: "Adjusts grenade damage.", evidence: "Damage=20" } };
  };
  await call({ hash, facts });
  assert.deepEqual(schema.required, ["evidence", "description"]);
  assert.deepEqual(schema.properties.evidence.enum, ["", ...facts]);
  assert.equal(description(), "Adds custom assets for Test.");
});

test("the newest-94 backfill includes MOTDFix_P at row 1222 and skips older or reviewed entries", async () => {
  const { db, call, hash } = setup();
  db.exec("UPDATE dump_files SET id=1221");
  assert.deepEqual(await (await call({})).json(), {});
  db.exec("UPDATE dump_files SET id=1222");
  assert.equal((await (await call({})).json()).key, hash + ".pak");
  db.exec("UPDATE dump_descriptions SET description='Fixes settings for later pages.' WHERE base_key='test'");
  assert.deepEqual(await (await call({})).json(), {});
});
