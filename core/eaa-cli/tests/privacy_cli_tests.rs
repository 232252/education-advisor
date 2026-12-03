use assert_cmd::Command;
use serde_json::Value;

fn eaa(dir: &tempfile::TempDir, args: &[&str]) -> assert_cmd::Command {
    let mut cmd = Command::cargo_bin("eaa").unwrap();
    cmd.current_dir(dir.path())
        .env("EAA_DATA_DIR", dir.path().join("data"))
        .env("EAA_PRIVACY_PASSWORD", "test-password")
        .args(args);
    cmd
}

#[test]
fn privacy_list_json_round_trips_entries() {
    let dir = tempfile::tempdir().unwrap();
    eaa(&dir, &["privacy", "init", "test-password"])
        .assert()
        .success();
    eaa(
        &dir,
        &[
            "privacy",
            "add",
            "--entity",
            "person",
            "--text",
            "张三\n李四",
        ],
    )
    .assert()
    .success();

    let assert = eaa(&dir, &["privacy", "list", "--output", "json"])
        .assert()
        .success();
    let value: Value = serde_json::from_slice(&assert.get_output().stdout).unwrap();
    assert_eq!(value["mappings"][0]["entityType"], "person");
    assert_eq!(value["mappings"][0]["pseudonym"], "person_001");
    assert_eq!(value["mappings"][0]["realName"], "张三\n李四");
}

#[test]
fn privacy_list_json_empty_and_wrong_password() {
    let dir = tempfile::tempdir().unwrap();
    eaa(&dir, &["privacy", "init", "test-password"])
        .assert()
        .success();

    let empty = eaa(&dir, &["privacy", "list", "--output", "json"])
        .assert()
        .success();
    let value: Value = serde_json::from_slice(&empty.get_output().stdout).unwrap();
    assert_eq!(value["mappings"], serde_json::json!([]));

    let mut wrong = Command::cargo_bin("eaa").unwrap();
    wrong
        .current_dir(dir.path())
        .env("EAA_DATA_DIR", dir.path().join("data"))
        .env("EAA_PRIVACY_PASSWORD", "wrong-password")
        .args(["privacy", "list", "--output", "json"])
        .assert()
        .failure()
        .stderr(predicates::str::contains("密码错误或文件损坏"));
}

#[test]
fn privacy_rejects_blank_names_and_invalid_custom_prefix() {
    let dir = tempfile::tempdir().unwrap();
    eaa(&dir, &["privacy", "init", "test-password"])
        .assert()
        .success();

    for name in ["", "   "] {
        eaa(
            &dir,
            &["privacy", "add", "--entity", "person", "--text", name],
        )
        .assert()
        .success()
        .stdout(predicates::str::contains("实体名不能为空"));
    }
    eaa(
        &dir,
        &["privacy", "add", "--entity", "   ", "--text", "张三"],
    )
    .assert()
    .success()
    .stdout(predicates::str::contains("实体类型前缀无效"));

    let listed = eaa(&dir, &["privacy", "list", "--output", "json"])
        .assert()
        .success();
    let value: Value = serde_json::from_slice(&listed.get_output().stdout).unwrap();
    assert_eq!(value["mappings"], serde_json::json!([]));
}

#[test]
fn privacy_auto_scan_skips_blank_student_names() {
    let dir = tempfile::tempdir().unwrap();
    let entities = dir.path().join("data/entities");
    std::fs::create_dir_all(&entities).unwrap();
    std::fs::write(
        entities.join("entities.json"),
        serde_json::json!({
            "entities": {
                "blank": { "name": "   " },
                "valid": { "name": "张三" }
            }
        })
        .to_string(),
    )
    .unwrap();

    eaa(&dir, &["privacy", "init", "test-password", "--auto-scan"])
        .assert()
        .success();
    let listed = eaa(&dir, &["privacy", "list", "--output", "json"])
        .assert()
        .success();
    let value: Value = serde_json::from_slice(&listed.get_output().stdout).unwrap();
    let mappings = value["mappings"].as_array().unwrap();
    assert_eq!(mappings.len(), 1);
    assert_eq!(mappings[0]["realName"], "张三");
}
