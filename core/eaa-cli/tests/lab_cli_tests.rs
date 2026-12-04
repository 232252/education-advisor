use assert_cmd::Command;
use serde_json::{json, Value};
use std::fs;
use std::process::Command as ProcessCommand;

fn env() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    eaa(&dir, &["lab", "init"]).assert().success();
    dir
}

fn eaa(dir: &tempfile::TempDir, args: &[&str]) -> assert_cmd::Command {
    let mut cmd = Command::cargo_bin("eaa").unwrap();
    cmd.current_dir(dir.path())
        .env("EAA_DATA_DIR", dir.path().join("data"))
        .args(args);
    cmd
}

fn output(dir: &tempfile::TempDir, args: &[&str]) -> Value {
    let assert = eaa(dir, args).assert().success();
    serde_json::from_slice(&assert.get_output().stdout).unwrap()
}

fn ledger(dir: &tempfile::TempDir) -> String {
    fs::read_to_string(dir.path().join("data/lab/lab.json")).unwrap()
}

fn state(dir: &tempfile::TempDir) -> Value {
    serde_json::from_str(&ledger(dir)).unwrap()
}

fn unit(id: &str) -> Value {
    json!({"id":id, "roomId":"room-1", "code":"A-01", "name":"药品柜", "category":"化学",
        "kind":"cabinet", "x":1.0, "y":2.0, "width":2.0, "depth":1.0, "height":3.0,
        "layers":[{"id":"layer-1", "name":"第一层", "order":1, "items":[]}],
        "missingFields":[], "status":"partial", "vendorExtension":{"keep":true}})
}

fn seed(dir: &tempfile::TempDir) {
    let import = json!({"schemaVersion":1,
        "futureRoot":{"keep":true},
        "buildings":[{"id":"building-1", "name":"教学楼", "floors":["floor-1"]}],
        "floors":[{"id":"floor-1", "buildingId":"building-1", "name":"一层", "order":1}],
        "rooms":[{"id":"room-1", "floorId":"floor-1", "name":"化学实验室", "width":10.0,
            "depth":8.0, "unitIds":[], "experimentIds":["exp-1"], "sourceIds":["src-1"]}],
        "experiments":[{"id":"exp-1", "name":"氧气制备", "tag":"必做",
            "needs":[{"name":"试管", "spec":"20ml", "quantity":2.0}]}],
        "sources":[{"id":"src-1", "file":"inventory.xlsx", "rows":[{"sheet":"器材", "row":2}],
            "state":"parsed", "time":"2026-12-01T00:00:00Z", "parser":"xlsx-rules"}],
        "standardRefs":[{"id":"std-1", "kind":"JY/T", "source":"JY/T 0385",
            "version":"2024", "locator":"table 2"}]});
    fs::write(
        dir.path().join("import.json"),
        serde_json::to_vec_pretty(&import).unwrap(),
    )
    .unwrap();
    let plan = output(
        dir,
        &["lab", "import", "--file", "import.json", "--dry-run"],
    );
    fs::write(
        dir.path().join("plan.json"),
        serde_json::to_vec_pretty(&plan["plan"]).unwrap(),
    )
    .unwrap();
    eaa(dir, &["lab", "apply", "--plan", "@plan.json"])
        .assert()
        .success();
}

#[test]
fn init_is_idempotent_only_when_absent_and_never_overwrites() {
    let dir = env();
    let before = ledger(&dir);
    eaa(&dir, &["lab", "init"])
        .assert()
        .failure()
        .stderr(predicates::str::contains("已存在"));
    assert_eq!(ledger(&dir), before);
    let value = state(&dir);
    assert_eq!(value["schemaVersion"], 1);
    assert_eq!(value["revision"], 0);
    assert_eq!(value["changes"], json!([]));
    assert!(!dir.path().join("data/events").exists());
}

#[test]
fn crud_and_undo_keep_audit_history() {
    let dir = env();
    seed(&dir);
    let first = output(
        &dir,
        &[
            "lab",
            "unit-upsert",
            "--unit",
            &unit("unit-1").to_string(),
            "--operator",
            "teacher-a",
        ],
    );
    assert_eq!(first["revision"], 2);
    let change_id = first["changeId"].as_str().unwrap();
    assert_eq!(
        output(&dir, &["lab", "get", "--kind", "unit", "--id", "unit-1"])["vendorExtension"]
            ["keep"],
        true
    );

    let item = json!({"id":"item-1", "name":"试管", "spec":"20ml", "quantity":1.0,
        "unit":"支", "status":"ok", "note":"", "standardRefs":["std-1"], "futureItem":42});
    let added = output(
        &dir,
        &[
            "lab",
            "item-upsert",
            "--unit-id",
            "unit-1",
            "--item",
            &item.to_string(),
        ],
    );
    let added_id = added["changeId"].as_str().unwrap();
    assert_eq!(
        output(&dir, &["lab", "get", "--kind", "item", "--id", "item-1"])["item"]["futureItem"],
        42
    );
    let check = output(
        &dir,
        &["lab", "check-experiment", "--experiment-id", "exp-1"],
    );
    assert_eq!(check["ready"], false);
    assert_eq!(check["shortages"][0]["missing"], 1.0);

    output(
        &dir,
        &[
            "lab",
            "item-upsert",
            "--unit-id",
            "unit-1",
            "--item",
            &json!({"id":"item-1", "name":"试管", "spec":"20ml", "quantity":2.0,
            "unit":"支", "status":"ok", "note":"复核", "standardRefs":["std-1"]})
            .to_string(),
        ],
    );
    assert_eq!(
        output(
            &dir,
            &["lab", "check-experiment", "--experiment-id", "exp-1"]
        )["ready"],
        true
    );
    let deleted = output(
        &dir,
        &[
            "lab",
            "item-delete",
            "--unit-id",
            "unit-1",
            "--item-id",
            "item-1",
        ],
    );
    eaa(&dir, &["lab", "get", "--kind", "item", "--id", "item-1"])
        .assert()
        .failure()
        .stderr(predicates::str::contains("不存在"));
    let undone = output(
        &dir,
        &[
            "lab",
            "undo",
            "--change-id",
            deleted["changeId"].as_str().unwrap(),
        ],
    );
    assert_eq!(undone["revision"], 6);
    assert_eq!(
        output(&dir, &["lab", "get", "--kind", "item", "--id", "item-1"])["item"]["note"],
        "复核"
    );
    let data = state(&dir);
    assert_eq!(data["changes"].as_array().unwrap().len(), 6);
    assert!(data["changes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["id"] == change_id));
    assert!(data["changes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["id"] == added_id));
    eaa(
        &dir,
        &[
            "lab",
            "undo",
            "--change-id",
            deleted["changeId"].as_str().unwrap(),
        ],
    )
    .assert()
    .failure()
    .stderr(predicates::str::contains("已撤销"));
}

#[test]
fn import_preview_apply_and_revision_conflict() {
    let dir = env();
    seed(&dir);
    let initial = ledger(&dir);
    let preview = output(&dir, &["lab", "import", "--file", "import.json"]);
    assert_eq!(preview["status"], "planned");
    assert_eq!(preview["plan"]["baseRevision"], 1);
    assert_eq!(preview["plan"]["operations"].as_array().unwrap().len(), 6);
    assert_eq!(
        ledger(&dir),
        initial,
        "both import forms are read-only previews"
    );

    output(
        &dir,
        &[
            "lab",
            "unit-upsert",
            "--unit",
            &unit("concurrent").to_string(),
        ],
    );
    eaa(&dir, &["lab", "apply", "--plan", "@plan.json"])
        .assert()
        .failure()
        .stderr(predicates::str::contains("baseRevision 冲突"));
    assert_eq!(state(&dir)["revision"], 2);

    let fresh = output(
        &dir,
        &["lab", "import", "--file", "import.json", "--dry-run"],
    );
    fs::write(
        dir.path().join("fresh-plan.json"),
        serde_json::to_vec_pretty(&fresh["plan"]).unwrap(),
    )
    .unwrap();
    let applied = output(&dir, &["lab", "apply", "--plan", "@fresh-plan.json"]);
    assert_eq!(applied["revision"], 3);
    assert_eq!(state(&dir)["futureRoot"]["keep"], true);
    eaa(&dir, &["lab", "apply", "--plan", "@fresh-plan.json"])
        .assert()
        .failure()
        .stderr(predicates::str::contains("baseRevision 冲突"));
}

#[test]
fn invalid_batch_is_fully_validated_before_any_write() {
    let dir = env();
    seed(&dir);
    let before = ledger(&dir);
    let bad = json!({"buildings":[{"id":"valid-new", "name":"新楼"}],
        "floors":[{"id":"bad-floor", "buildingId":"missing", "name":"坏楼层", "order":1}]});
    fs::write(
        dir.path().join("bad.json"),
        serde_json::to_vec_pretty(&bad).unwrap(),
    )
    .unwrap();
    eaa(&dir, &["lab", "import", "--file", "bad.json", "--dry-run"])
        .assert()
        .failure()
        .stderr(predicates::str::contains("不存在"));
    assert_eq!(ledger(&dir), before);
    assert!(!dir.path().join("data/lab/lab.tmp").exists());

    let duplicate = json!({"units":[unit("dup"), unit("dup")]});
    fs::write(
        dir.path().join("duplicate.json"),
        serde_json::to_vec_pretty(&duplicate).unwrap(),
    )
    .unwrap();
    eaa(&dir, &["lab", "import", "--file", "duplicate.json"])
        .assert()
        .failure()
        .stderr(predicates::str::contains("重复"));
    assert_eq!(ledger(&dir), before);
}

#[test]
fn corrupt_data_is_reported_and_preserved_for_every_operation() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("data/lab")).unwrap();
    let path = dir.path().join("data/lab/lab.json");
    fs::write(&path, "{broken json").unwrap();
    for args in [
        vec!["lab", "get"],
        vec!["lab", "init"],
        vec!["lab", "export"],
        vec!["lab", "unit-upsert", "--unit", &unit("x").to_string()],
        vec!["lab", "undo", "--change-id", "nope"],
    ] {
        eaa(&dir, &args).assert().failure();
    }
    assert_eq!(fs::read_to_string(&path).unwrap(), "{broken json");
    assert!(!dir.path().join("data/lab/lab.tmp").exists());
}

#[test]
fn paths_and_input_validation_are_rejected() {
    let dir = env();
    seed(&dir);
    let before = ledger(&dir);
    for args in [
        vec!["lab", "export", "--file", "../escape.json"],
        vec![
            "lab",
            "export",
            "--file",
            &dir.path().join("absolute.json").display().to_string(),
        ],
        vec!["lab", "export", "--file", "lab/lab.json"],
        vec!["lab", "import", "--file", "../escape.json"],
        vec!["lab", "get", "--kind", "unknown", "--id", "x"],
        vec!["lab", "unit-upsert", "--unit", "{}"],
        vec![
            "lab",
            "unit-upsert",
            "--unit",
            &json!({"id":"../bad"}).to_string(),
        ],
    ] {
        eaa(&dir, &args).assert().failure();
        assert_eq!(ledger(&dir), before);
    }
    assert!(!dir.path().join("escape.json").exists());
    assert!(!dir.path().join("data/escape.json").exists());

    let mut negative = unit("negative");
    negative["width"] = json!(-1.0);
    eaa(
        &dir,
        &["lab", "unit-upsert", "--unit", &negative.to_string()],
    )
    .assert()
    .failure()
    .stderr(predicates::str::contains("非法"));
    assert_eq!(ledger(&dir), before);
    let exported = output(&dir, &["lab", "export", "--file", "exports/ledger.json"]);
    assert_eq!(exported["status"], "exported");
    assert!(dir.path().join("data/exports/ledger.json").exists());
    assert_eq!(ledger(&dir), before);
}

#[test]
fn undo_rejects_old_snapshots_and_tampered_plans() {
    let dir = env();
    seed(&dir);
    let first = output(
        &dir,
        &["lab", "unit-upsert", "--unit", &unit("one").to_string()],
    );
    let second = output(
        &dir,
        &["lab", "unit-upsert", "--unit", &unit("two").to_string()],
    );
    eaa(
        &dir,
        &[
            "lab",
            "undo",
            "--change-id",
            first["changeId"].as_str().unwrap(),
        ],
    )
    .assert()
    .failure()
    .stderr(predicates::str::contains("最近一次"));
    let undone = output(
        &dir,
        &[
            "lab",
            "undo",
            "--change-id",
            second["changeId"].as_str().unwrap(),
        ],
    );
    assert_eq!(undone["status"], "undone");
    assert_eq!(state(&dir)["changes"].as_array().unwrap().len(), 4);
    assert_eq!(
        output(&dir, &["lab", "get", "--kind", "unit", "--id", "one"])["id"],
        "one"
    );
    eaa(&dir, &["lab", "get", "--kind", "unit", "--id", "two"])
        .assert()
        .failure()
        .stderr(predicates::str::contains("不存在"));

    let mut plan = output(&dir, &["lab", "import", "--file", "import.json"])["plan"].clone();
    plan["data"]["buildings"][0]["name"] = json!("篡改");
    fs::write(
        dir.path().join("tampered.json"),
        serde_json::to_vec_pretty(&plan).unwrap(),
    )
    .unwrap();
    eaa(&dir, &["lab", "apply", "--plan", "@tampered.json"])
        .assert()
        .failure()
        .stderr(predicates::str::contains("planId 不匹配"));
}

#[test]
fn concurrent_writers_serialize_revisions_and_json_is_stable() {
    let dir = env();
    seed(&dir);
    let mut children = Vec::new();
    for i in 0..6 {
        let exe = assert_cmd::cargo::cargo_bin("eaa");
        let data = dir.path().join("data");
        let cwd = dir.path().to_path_buf();
        children.push(std::thread::spawn(move || {
            ProcessCommand::new(exe)
                .current_dir(cwd)
                .env("EAA_DATA_DIR", data)
                .args([
                    "lab",
                    "unit-upsert",
                    "--unit",
                    &unit(&format!("u-{i}")).to_string(),
                ])
                .output()
                .unwrap()
        }));
    }
    for child in children {
        assert!(child.join().unwrap().status.success());
    }
    let data = state(&dir);
    assert_eq!(data["revision"], 7);
    assert_eq!(data["units"].as_array().unwrap().len(), 6);
    assert_eq!(data["changes"].as_array().unwrap().len(), 7);
    let first = output(&dir, &["lab", "get"]);
    let second = output(&dir, &["lab", "export"]);
    assert_eq!(first, second);
}

#[test]
fn changes_lists_metadata_newest_first_without_snapshots() {
    let dir = env();
    seed(&dir);
    let first = output(
        &dir,
        &["lab", "unit-upsert", "--unit", &unit("unit-1").to_string()],
    );
    let second = output(
        &dir,
        &["lab", "unit-upsert", "--unit", &unit("unit-2").to_string()],
    );
    let undone = output(
        &dir,
        &["lab", "undo", "--change-id", second["changeId"].as_str().unwrap()],
    );

    let listed = output(&dir, &["lab", "changes"]);
    assert_eq!(listed["status"], "listed");
    assert_eq!(listed["revision"], undone["revision"]);
    assert_eq!(listed["total"], 4);

    let rows = listed["changes"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    // 倒序：最新（undo）在最前
    assert_eq!(rows[0]["id"], undone["changeId"]);
    assert_eq!(rows[0]["kind"], "undo");
    assert_eq!(rows[0]["undoneBy"], Value::Null);
    // 被撤销的那条带上 undoneBy 指向 undo 记录
    assert_eq!(rows[1]["id"], second["changeId"]);
    assert_eq!(rows[1]["undoneBy"], undone["changeId"]);
    // 更早的两条：unit-1 的变更、seed 的导入应用
    assert_eq!(rows[2]["id"], first["changeId"]);
    assert_eq!(rows[2]["undoneBy"], Value::Null);

    // 元信息之外不得带 before/after 全量快照（get 才带）
    for row in rows {
        assert!(row.get("before").is_none());
        assert!(row.get("after").is_none());
        assert!(row["timestamp"].is_string());
        assert!(row["operator"].is_string());
        assert!(row["baseRevision"].is_number());
        assert!(row["resultRevision"].is_number());
    }
}

#[test]
fn changes_respects_limit_and_rejects_zero() {
    let dir = env();
    seed(&dir);
    for id in ["u-1", "u-2", "u-3"] {
        output(&dir, &["lab", "unit-upsert", "--unit", &unit(id).to_string()]);
    }

    let limited = output(&dir, &["lab", "changes", "--limit", "2"]);
    assert_eq!(limited["total"], 4);
    assert_eq!(limited["changes"].as_array().unwrap().len(), 2);

    // 缺省上限 50：4 条全在
    let all = output(&dir, &["lab", "changes"]);
    assert_eq!(all["changes"].as_array().unwrap().len(), 4);

    eaa(&dir, &["lab", "changes", "--limit", "0"])
        .assert()
        .failure()
        .stderr(predicates::str::contains("limit"));
}

#[test]
fn changes_on_empty_ledger_returns_no_rows() {
    let dir = env();
    let listed = output(&dir, &["lab", "changes"]);
    assert_eq!(listed["status"], "listed");
    assert_eq!(listed["total"], 0);
    assert_eq!(listed["changes"].as_array().unwrap().len(), 0);
}
