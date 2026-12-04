//! M1 lab ledger. The CLI is the only writer; this file is independent of student events.
//! Unknown object fields are retained in `extra` and written back unchanged. Unknown enum-like
//! values are accepted only where the design leaves the vocabulary open (kind/category/state/etc.).
use crate::storage::{atomic_write_json, FileLock, SharedFileLock};
use crate::types::{AppError, OutputMode};
use clap::Subcommand;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

pub const LAB_DIR: &str = "lab";
pub const LAB_FILE: &str = "lab.json";
pub const SCHEMA_VERSION: u32 = 1;

type Extra = BTreeMap<String, Value>;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LabData {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub buildings: Vec<Building>,
    #[serde(default)]
    pub floors: Vec<Floor>,
    #[serde(default)]
    pub rooms: Vec<Room>,
    #[serde(default)]
    pub units: Vec<Unit>,
    #[serde(default)]
    pub experiments: Vec<Experiment>,
    #[serde(default)]
    pub sources: Vec<Source>,
    #[serde(default)]
    pub standard_refs: Vec<StandardRef>,
    #[serde(default)]
    pub changes: Vec<Change>,
    #[serde(flatten)]
    pub extra: Extra,
}

fn default_schema_version() -> u32 {
    SCHEMA_VERSION
}

macro_rules! entity {
    ($name:ident, $($field:ident: $ty:ty => $wire:literal),+ $(,)?) => {
        #[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
        #[serde(default)]
        pub struct $name {
            $(
                #[serde(rename = $wire)]
                pub $field: $ty,
            )+
            #[serde(flatten)]
            pub extra: Extra,
        }
    };
}

entity!(Building, id: String => "id", name: String => "name", floors: Vec<String> => "floors");
entity!(Floor, id: String => "id", building_id: String => "buildingId", name: String => "name", order: i64 => "order");
entity!(Room, id: String => "id", floor_id: String => "floorId", name: String => "name", width: f64 => "width", depth: f64 => "depth",
    unit_ids: Vec<String> => "unitIds", experiment_ids: Vec<String> => "experimentIds", source_ids: Vec<String> => "sourceIds");
entity!(Unit, id: String => "id", room_id: String => "roomId", code: String => "code", name: String => "name", category: String => "category",
    kind: String => "kind", x: f64 => "x", y: f64 => "y", width: f64 => "width", depth: f64 => "depth", height: f64 => "height", layers: Vec<Layer> => "layers",
    missing_fields: Vec<String> => "missingFields", source_id: Option<String> => "sourceId", confidence: Option<f64> => "confidence", status: String => "status");
entity!(Layer, id: String => "id", name: String => "name", order: i64 => "order", items: Vec<Item> => "items");
entity!(Item, id: String => "id", name: String => "name", spec: String => "spec", quantity: f64 => "quantity", unit: String => "unit",
    status: String => "status", note: String => "note", standard_refs: Vec<String> => "standardRefs");
entity!(Experiment, id: String => "id", name: String => "name", tag: String => "tag", needs: Vec<ExperimentNeed> => "needs");
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ExperimentNeed {
    pub name: String,
    #[serde(default)]
    pub spec: String,
    pub quantity: f64,
    #[serde(flatten)]
    pub extra: Extra,
}
entity!(Source, id: String => "id", file: String => "file", rows: Vec<Value> => "rows", state: String => "state", time: String => "time", parser: String => "parser");
entity!(StandardRef, id: String => "id", kind: String => "kind", source: String => "source", version: String => "version", locator: String => "locator");

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub id: String,
    pub kind: String,
    pub operator: String,
    pub timestamp: String,
    pub base_revision: u64,
    pub result_revision: u64,
    pub before: Box<LabData>,
    pub after: Box<LabData>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undone_by: Option<String>,
    #[serde(flatten)]
    pub extra: Extra,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    pub plan_id: String,
    pub base_revision: u64,
    pub operations: Vec<PlanOperation>,
    pub data: Box<LabData>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanOperation {
    pub op: String,
    pub entity: String,
    pub id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MutationResult {
    change_id: String,
    revision: u64,
    operation: String,
}

#[derive(Subcommand, Clone, Debug)]
pub enum LabSubcommand {
    /// Create an empty ledger; never overwrite an existing file
    Init,
    /// Read the ledger or one resource
    Get {
        #[arg(long)]
        kind: Option<String>,
        #[arg(long)]
        id: Option<String>,
    },
    /// Export the complete ledger (stdout unless --file is supplied)
    Export {
        /// Path relative to EAA_DATA_DIR; absolute and parent paths are rejected
        #[arg(long)]
        file: Option<String>,
    },
    /// Parse and merge a JSON ledger, returning a preview plan without writing
    Import {
        #[arg(long)]
        file: PathBuf,
        #[arg(long)]
        dry_run: bool,
    },
    /// Apply a preview only if its baseRevision still matches
    Apply {
        /// Plan JSON, @file, or path to a plan file
        #[arg(long)]
        plan: String,
    },
    /// Create or replace a complete unit (including layers/items)
    UnitUpsert {
        #[arg(long)]
        unit: String,
        #[arg(long, default_value = "teacher")]
        operator: String,
    },
    /// Create or replace an item within a unit
    ItemUpsert {
        #[arg(long)]
        item: String,
        #[arg(long)]
        unit_id: String,
        #[arg(long, default_value = "teacher")]
        operator: String,
    },
    /// Delete an item; the audit snapshot retains its contents
    ItemDelete {
        #[arg(long)]
        unit_id: String,
        #[arg(long)]
        item_id: String,
        #[arg(long, default_value = "teacher")]
        operator: String,
    },
    /// Compare experiment requirements against inventory
    CheckExperiment {
        #[arg(long)]
        experiment_id: String,
    },
    /// Restore the snapshot before a change, retaining all audit records
    Undo {
        #[arg(long = "change-id")]
        change_id: String,
        #[arg(long, default_value = "teacher")]
        operator: String,
    },
    /// List change metadata (newest first) without the before/after snapshots
    Changes {
        /// Maximum number of entries to return (default 50)
        #[arg(long)]
        limit: Option<usize>,
    },
}

/// `lab changes` 的默认条数上限。
pub const DEFAULT_CHANGES_LIMIT: usize = 50;

pub fn lab_path() -> PathBuf {
    crate::storage::get_data_dir().join(LAB_DIR).join(LAB_FILE)
}

fn validation(message: impl Into<String>) -> AppError {
    AppError::Validation(message.into())
}

fn corrupt(path: &Path, error: serde_json::Error) -> AppError {
    AppError::Validation(format!("损坏的实验室 JSON {}: {}", path.display(), error))
}

pub fn load(path: &Path) -> Result<LabData, AppError> {
    let content = fs::read_to_string(path)?;
    serde_json::from_str(&content).map_err(|e| corrupt(path, e))
}

fn load_nolock(path: &Path) -> Result<LabData, AppError> {
    if !path.exists() {
        return Err(validation(format!(
            "台账不存在: {}；请先运行 eaa lab init",
            path.display()
        )));
    }
    let data = load(path)?;
    if data.schema_version != SCHEMA_VERSION {
        return Err(validation(format!(
            "不支持的 lab schemaVersion: {}（期望 {}）",
            data.schema_version, SCHEMA_VERSION
        )));
    }
    validate(&data)?;
    Ok(data)
}

/// Shared lock for every read, including check-experiment and previews.
pub fn read() -> Result<LabData, AppError> {
    let _lock = SharedFileLock::acquire()?;
    load_nolock(&lab_path())
}

fn write(path: &Path, data: &LabData) -> Result<(), AppError> {
    fs::create_dir_all(
        path.parent()
            .ok_or_else(|| validation("台账路径无父目录"))?,
    )?;
    atomic_write_json(&path.to_path_buf(), data)
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn check_id(id: &str, label: &str) -> Result<(), AppError> {
    if id.is_empty()
        || id.trim() != id
        || id == "."
        || id == ".."
        || id.len() > 128
        || id.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
    {
        return Err(validation(format!("非法 {label} id: {id:?}")));
    }
    Ok(())
}

fn check_unique<'a>(ids: impl Iterator<Item = &'a String>, label: &str) -> Result<(), AppError> {
    let mut seen = HashSet::new();
    for id in ids {
        check_id(id, label)?;
        if !seen.insert(id) {
            return Err(validation(format!("重复 {label} id: {id}")));
        }
    }
    Ok(())
}

fn finite(value: f64, label: &str, positive: bool) -> Result<(), AppError> {
    if !value.is_finite() || value < 0.0 || (positive && value == 0.0) {
        return Err(validation(format!(
            "非法 {label}: {value}（需为{}有限数）",
            if positive { "正" } else { "非负" }
        )));
    }
    Ok(())
}

fn ensure_ref(id: &str, set: &HashSet<&str>, label: &str) -> Result<(), AppError> {
    if !set.contains(id) {
        return Err(validation(format!("{label} 引用不存在的 id: {id}")));
    }
    Ok(())
}

fn ensure_refs(ids: &[String], set: &HashSet<&str>, label: &str) -> Result<(), AppError> {
    check_unique(ids.iter(), label)?;
    for id in ids {
        ensure_ref(id, set, label)?;
    }
    Ok(())
}

fn sync_room_units(data: &mut LabData) {
    for room in &mut data.rooms {
        room.unit_ids = data
            .units
            .iter()
            .filter(|u| u.room_id == room.id)
            .map(|u| u.id.clone())
            .collect();
    }
    for building in &mut data.buildings {
        building.floors = data
            .floors
            .iter()
            .filter(|f| f.building_id == building.id)
            .map(|f| f.id.clone())
            .collect();
    }
}

pub fn validate(data: &LabData) -> Result<(), AppError> {
    check_unique(data.buildings.iter().map(|v| &v.id), "building")?;
    check_unique(data.floors.iter().map(|v| &v.id), "floor")?;
    check_unique(data.rooms.iter().map(|v| &v.id), "room")?;
    check_unique(data.units.iter().map(|v| &v.id), "unit")?;
    check_unique(data.experiments.iter().map(|v| &v.id), "experiment")?;
    check_unique(data.sources.iter().map(|v| &v.id), "source")?;
    check_unique(data.standard_refs.iter().map(|v| &v.id), "standardRef")?;

    let buildings: HashSet<_> = data.buildings.iter().map(|v| v.id.as_str()).collect();
    let floors: HashSet<_> = data.floors.iter().map(|v| v.id.as_str()).collect();
    let rooms: HashSet<_> = data.rooms.iter().map(|v| v.id.as_str()).collect();
    let units: HashSet<_> = data.units.iter().map(|v| v.id.as_str()).collect();
    let experiments: HashSet<_> = data.experiments.iter().map(|v| v.id.as_str()).collect();
    let sources: HashSet<_> = data.sources.iter().map(|v| v.id.as_str()).collect();
    let standards: HashSet<_> = data.standard_refs.iter().map(|v| v.id.as_str()).collect();

    for building in &data.buildings {
        if building.name.trim().is_empty() {
            return Err(validation(format!("building {} 缺少 name", building.id)));
        }
        ensure_refs(&building.floors, &floors, "building.floors")?;
    }
    for floor in &data.floors {
        if floor.name.trim().is_empty() {
            return Err(validation(format!("floor {} 缺少 name", floor.id)));
        }
        ensure_ref(&floor.building_id, &buildings, "floor.buildingId")?;
    }
    for room in &data.rooms {
        if room.name.trim().is_empty() {
            return Err(validation(format!("room {} 缺少 name", room.id)));
        }
        finite(room.width, &format!("room {} width", room.id), true)?;
        finite(room.depth, &format!("room {} depth", room.id), true)?;
        ensure_ref(&room.floor_id, &floors, "room.floorId")?;
        ensure_refs(&room.unit_ids, &units, "room.unitIds")?;
        ensure_refs(&room.experiment_ids, &experiments, "room.experimentIds")?;
        ensure_refs(&room.source_ids, &sources, "room.sourceIds")?;
        for id in &room.unit_ids {
            let unit = data
                .units
                .iter()
                .find(|u| &u.id == id)
                .expect("validated unit reference");
            if unit.room_id != room.id {
                return Err(validation(format!(
                    "unit {id} roomId 与 room.unitIds 不一致"
                )));
            }
        }
    }

    let mut item_ids = HashSet::new();
    for unit in &data.units {
        if unit.name.trim().is_empty() || unit.code.trim().is_empty() {
            return Err(validation(format!("unit {} 缺少 name/code", unit.id)));
        }
        ensure_ref(&unit.room_id, &rooms, "unit.roomId")?;
        let room = data
            .rooms
            .iter()
            .find(|r| r.id == unit.room_id)
            .expect("validated room reference");
        if !room.unit_ids.contains(&unit.id) {
            return Err(validation(format!(
                "unit {} 未列入 room {}.unitIds",
                unit.id, room.id
            )));
        }
        for (value, name) in [
            (unit.x, "x"),
            (unit.y, "y"),
            (unit.width, "width"),
            (unit.depth, "depth"),
            (unit.height, "height"),
        ] {
            finite(
                value,
                &format!("unit {} {name}", unit.id),
                matches!(name, "width" | "depth"),
            )?;
        }
        if !matches!(unit.status.as_str(), "complete" | "partial" | "unknown") {
            return Err(validation(format!(
                "unit {} 非法 status: {}",
                unit.id, unit.status
            )));
        }
        if let Some(source) = &unit.source_id {
            ensure_ref(source, &sources, "unit.sourceId")?;
        }
        if let Some(confidence) = unit.confidence {
            if unit.source_id.is_none() {
                return Err(validation(format!(
                    "unit {} confidence 需要 sourceId",
                    unit.id
                )));
            }
            if !confidence.is_finite() || !(0.0..=1.0).contains(&confidence) {
                return Err(validation(format!(
                    "unit {} confidence 必须在 0..=1",
                    unit.id
                )));
            }
        }
        check_unique(unit.layers.iter().map(|v| &v.id), "layer")?;
        for layer in &unit.layers {
            check_unique(layer.items.iter().map(|v| &v.id), "item")?;
            for item in &layer.items {
                check_id(&item.id, "item")?;
                if !item_ids.insert(item.id.clone()) {
                    return Err(validation(format!("重复 item id: {}", item.id)));
                }
                if item.name.trim().is_empty() {
                    return Err(validation(format!("item {} 缺少 name", item.id)));
                }
                if !item.quantity.is_finite() || item.quantity < 0.0 {
                    return Err(validation(format!(
                        "item {} quantity 必须为非负有限数",
                        item.id
                    )));
                }
                if !matches!(item.status.as_str(), "ok" | "missing") {
                    return Err(validation(format!(
                        "item {} 非法 status: {}",
                        item.id, item.status
                    )));
                }
                ensure_refs(&item.standard_refs, &standards, "item.standardRefs")?;
            }
        }
    }
    for experiment in &data.experiments {
        if experiment.name.trim().is_empty() {
            return Err(validation(format!(
                "experiment {} 缺少 name",
                experiment.id
            )));
        }
        for need in &experiment.needs {
            if need.name.trim().is_empty() || !need.quantity.is_finite() || need.quantity < 0.0 {
                return Err(validation(format!(
                    "experiment {} 含非法需求",
                    experiment.id
                )));
            }
        }
    }
    for source in &data.sources {
        if source.file.trim().is_empty()
            || source.time.trim().is_empty()
            || source.parser.trim().is_empty()
        {
            return Err(validation(format!(
                "source {} 缺少 file/time/parser",
                source.id
            )));
        }
    }
    for standard in &data.standard_refs {
        if [
            &standard.kind,
            &standard.source,
            &standard.version,
            &standard.locator,
        ]
        .iter()
        .any(|v| v.trim().is_empty())
        {
            return Err(validation(format!(
                "standardRef {} 缺少 kind/source/version/locator",
                standard.id
            )));
        }
    }
    check_unique(data.changes.iter().map(|v| &v.id), "change")?;
    let mut expected_revision = 0;
    for change in &data.changes {
        if change.base_revision != expected_revision {
            return Err(validation(format!("change {} revision 不连续", change.id)));
        }
        expected_revision = change.result_revision;
        if change.kind.trim().is_empty()
            || change.operator.trim().is_empty()
            || change.timestamp.trim().is_empty()
        {
            return Err(validation(format!("change {} 缺少审计字段", change.id)));
        }
        if change.result_revision != change.base_revision + 1 {
            return Err(validation(format!("change {} revision 不连续", change.id)));
        }
        if let Some(undo) = &change.undone_by {
            let change_ids: HashSet<_> = data.changes.iter().map(|c| c.id.as_str()).collect();
            ensure_ref(undo, &change_ids, "change.undoneBy")?;
        }
    }
    if expected_revision != data.revision {
        return Err(validation(format!(
            "台账 revision {} 与审计末尾 {} 不一致",
            data.revision, expected_revision
        )));
    }
    Ok(())
}

fn init(path: &Path) -> Result<Value, AppError> {
    use std::io::Write;
    let _lock = FileLock::acquire()?;
    let parent = path
        .parent()
        .ok_or_else(|| validation("台账路径无父目录"))?;
    fs::create_dir_all(parent)?;
    let data = LabData {
        schema_version: SCHEMA_VERSION,
        ..LabData::default()
    };
    let bytes = serde_json::to_vec_pretty(&data).map_err(AppError::Json)?;
    let tmp = parent.join(format!(".lab-init-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        // Atomic publish without overwrite: hard_link fails if the destination already exists.
        fs::hard_link(&tmp, path).map_err(|e| {
            validation(format!(
                "初始化失败（文件可能已存在）{}: {e}",
                path.display()
            ))
        })?;
        Ok::<(), AppError>(())
    })();
    let _ = fs::remove_file(&tmp);
    result?;
    Ok(json!({"status":"initialized", "path":path.display().to_string(), "revision":data.revision}))
}

fn upsert<T: Clone>(items: &mut Vec<T>, id: impl Fn(&T) -> &str, value: T) -> T {
    if let Some(existing) = items.iter_mut().find(|v| id(v) == id(&value)) {
        *existing = value.clone();
    } else {
        items.push(value.clone());
    }
    value
}

fn snapshot(data: &LabData) -> Box<LabData> {
    let mut snapshot = data.clone();
    snapshot.revision = 0;
    snapshot.changes.clear();
    Box::new(snapshot)
}

fn commit(
    data: &mut LabData,
    path: &Path,
    kind: &str,
    operator: &str,
    before: Box<LabData>,
) -> Result<MutationResult, AppError> {
    if operator.trim().is_empty() {
        return Err(validation("operator 不能为空"));
    }
    let base_revision = data.revision;
    data.revision = data
        .revision
        .checked_add(1)
        .ok_or_else(|| validation("revision 溢出"))?;
    sync_room_units(data);
    let after = snapshot(data);
    let id = format!(
        "chg_{}",
        &uuid::Uuid::new_v4().to_string().replace("-", "")[..16]
    );
    data.changes.push(Change {
        id: id.clone(),
        kind: kind.to_string(),
        operator: operator.to_string(),
        timestamp: now(),
        base_revision,
        result_revision: data.revision,
        before,
        after: after.clone(),
        undone_by: None,
        extra: Extra::new(),
    });
    validate(data)?;
    // The entire ledger (including the new audit record) is replaced in one atomic rename.
    write(path, data)?;
    Ok(MutationResult {
        change_id: id,
        revision: data.revision,
        operation: kind.to_string(),
    })
}

fn commit_unit(
    data: &mut LabData,
    path: &Path,
    value: Unit,
    operator: &str,
) -> Result<Value, AppError> {
    let before = snapshot(data);
    let unit = upsert(&mut data.units, |v| &v.id, value);
    let result = commit(data, path, "unit-upsert", operator, before)?;
    Ok(
        json!({"status":"changed", "changeId":result.change_id, "revision":result.revision,
        "unit":unit}),
    )
}

fn merge_import(current: &mut LabData, imported: LabData) -> Result<Vec<PlanOperation>, AppError> {
    let mut operations = Vec::new();
    macro_rules! merge {
        ($field:ident, $kind:literal) => {
            let mut seen = HashSet::new();
            for value in imported.$field {
                let id = value.id.clone();
                if !seen.insert(id.clone()) {
                    return Err(validation(format!("导入中重复 {} id: {id}", $kind)));
                }
                upsert(&mut current.$field, |v| &v.id, value);
                operations.push(PlanOperation {
                    op: "upsert".into(),
                    entity: $kind.into(),
                    id,
                });
            }
        };
    }
    // Fixed order makes previews stable. Extensions on the imported root are merged, but
    // imported revision/changes are deliberately ignored: previews never rewrite audit history.
    merge!(buildings, "building");
    merge!(floors, "floor");
    merge!(rooms, "room");
    merge!(units, "unit");
    merge!(experiments, "experiment");
    merge!(sources, "source");
    merge!(standard_refs, "standard-ref");
    for (key, value) in imported.extra {
        current.extra.insert(key, value);
    }
    sync_room_units(current);
    Ok(operations)
}

fn plan_id(
    base_revision: u64,
    data: &LabData,
    operations: &[PlanOperation],
) -> Result<String, AppError> {
    let payload = json!({"baseRevision":base_revision, "data":data, "operations":operations});
    let bytes = serde_json::to_vec(&payload).map_err(AppError::Json)?;
    Ok(format!("plan_{}", hex(&Sha256::digest(bytes))))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn parse_input(input: &str, what: &str) -> Result<Value, AppError> {
    let value = if let Some(path) = input.strip_prefix('@') {
        let path = resolve_input_path(Path::new(path), false)?;
        load_value(&path)?
    } else if input.trim_start().starts_with(['{', '[']) {
        serde_json::from_str(input).map_err(|e| validation(format!("非法 {what} JSON: {e}")))?
    } else {
        load_value(&resolve_input_path(Path::new(input), false)?)?
    };
    Ok(value)
}

fn load_value(path: &Path) -> Result<Value, AppError> {
    let content = fs::read_to_string(path)?;
    serde_json::from_str(&content)
        .map_err(|e| validation(format!("JSON 解析失败 {}: {e}", path.display())))
}

fn resolve_input_path(path: &Path, lab_relative: bool) -> Result<PathBuf, AppError> {
    if path.as_os_str().is_empty() {
        return Err(validation("输入路径不能为空"));
    }
    if path.is_absolute()
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(validation(format!(
            "输入路径必须是相对路径且不能含 '..': {}",
            path.display()
        )));
    }
    Ok(if lab_relative {
        crate::storage::get_data_dir().join(path)
    } else {
        path.to_path_buf()
    })
}

fn import(path: &Path, file: &Path, dry_run: bool) -> Result<Value, AppError> {
    let input_path = resolve_input_path(file, false)?;
    let imported: LabData = load(&input_path)?;
    if imported.schema_version != SCHEMA_VERSION {
        return Err(validation(format!(
            "导入 schemaVersion 不支持: {}",
            imported.schema_version
        )));
    }
    let _lock = SharedFileLock::acquire()?;
    let mut target = load_nolock(path)?;
    let operations = merge_import(&mut target, imported)?;
    validate(&target)?;
    let plan = Plan {
        plan_id: plan_id(target.revision, &target, &operations)?,
        base_revision: target.revision,
        operations,
        data: Box::new(target),
    };
    let preview = json!({"status":if dry_run {"preview"} else {"planned"}, "plan":plan,
        "message":"预览未写入；确认后使用 lab apply --plan <plan.json 或 @plan.json>"});
    if !dry_run {
        // --dry-run is explicit in the contract; both forms return a preview and never write.
    }
    Ok(preview)
}

fn apply(path: &Path, input: &str) -> Result<Value, AppError> {
    let plan: Plan = serde_json::from_value(parse_input(input, "plan")?)
        .map_err(|e| validation(format!("非法计划: {e}")))?;
    let _lock = FileLock::acquire()?;
    let mut current = load_nolock(path)?;
    if plan.base_revision != current.revision {
        return Err(validation(format!(
            "baseRevision 冲突: 计划={}, 当前={}；请重新导入预览",
            plan.base_revision, current.revision
        )));
    }
    let expected_id = plan_id(plan.base_revision, &plan.data, &plan.operations)?;
    if plan.plan_id != expected_id {
        return Err(validation("计划内容校验失败（planId 不匹配）"));
    }
    if plan.data.schema_version != SCHEMA_VERSION {
        return Err(validation("计划 schemaVersion 不支持"));
    }
    let before = snapshot(&current);
    let mut next = (*plan.data).clone();
    next.revision = current.revision;
    next.changes = current.changes.clone();
    // commit revalidates the complete next state, including the new audit record, before writing.
    current = next;
    let result = commit(&mut current, path, "import", "teacher", before)?;
    Ok(
        json!({"status":"applied", "changeId":result.change_id, "revision":result.revision,
        "operations":plan.operations.len()}),
    )
}

fn find_item<'a>(data: &'a LabData, unit_id: &str, item_id: &str) -> Result<&'a Item, AppError> {
    let unit = data
        .units
        .iter()
        .find(|u| u.id == unit_id)
        .ok_or_else(|| validation(format!("unit 不存在: {unit_id}")))?;
    unit.layers
        .iter()
        .flat_map(|l| &l.items)
        .find(|i| i.id == item_id)
        .ok_or_else(|| validation(format!("item {item_id} 不存在于 unit {unit_id}")))
}

fn item_mutation(
    path: &Path,
    unit_id: &str,
    item_id: &str,
    replacement: Option<Item>,
    operator: &str,
) -> Result<Value, AppError> {
    let is_upsert = replacement.is_some();
    let _lock = FileLock::acquire()?;
    let mut data = load_nolock(path)?;
    let before = snapshot(&data);
    let unit = data
        .units
        .iter_mut()
        .find(|u| u.id == unit_id)
        .ok_or_else(|| validation(format!("unit 不存在: {unit_id}")))?;
    let result_item = match replacement {
        Some(item) => {
            if let Some(layer) = unit
                .layers
                .iter_mut()
                .find(|l| l.items.iter().any(|i| i.id == item_id))
            {
                let slot = layer
                    .items
                    .iter_mut()
                    .find(|i| i.id == item_id)
                    .expect("item exists");
                *slot = item.clone();
            } else {
                let layer = unit.layers.first_mut().ok_or_else(|| {
                    validation(format!(
                        "unit {unit_id} 无 layer，请先 unit-upsert 完整结构"
                    ))
                })?;
                layer.items.push(item.clone());
            }
            serde_json::to_value(item).map_err(AppError::Json)?
        }
        None => {
            let existing = unit
                .layers
                .iter()
                .flat_map(|l| &l.items)
                .find(|i| i.id == item_id)
                .ok_or_else(|| validation(format!("item {item_id} 不存在于 unit {unit_id}")))?
                .clone();
            for layer in &mut unit.layers {
                layer.items.retain(|i| i.id != item_id);
            }
            serde_json::to_value(existing).map_err(AppError::Json)?
        }
    };
    let result = commit(
        &mut data,
        path,
        if is_upsert {
            "item-upsert"
        } else {
            "item-delete"
        },
        operator,
        before,
    )?;
    Ok(
        json!({"status":"changed", "changeId":result.change_id, "revision":result.revision,
        "unitId":unit_id, "itemId":item_id, "item":result_item}),
    )
}

fn check_experiment(data: &LabData, id: &str) -> Result<Value, AppError> {
    let experiment = data
        .experiments
        .iter()
        .find(|e| e.id == id)
        .ok_or_else(|| validation(format!("experiment 不存在: {id}")))?;
    let mut requirements = Vec::new();
    let mut shortages = Vec::new();
    for need in &experiment.needs {
        let matches: Vec<_> = data
            .units
            .iter()
            .flat_map(|u| &u.layers)
            .flat_map(|l| &l.items)
            .filter(|i| {
                i.status == "ok"
                    && i.name.eq_ignore_ascii_case(need.name.trim())
                    && (need.spec.trim().is_empty()
                        || i.spec.eq_ignore_ascii_case(need.spec.trim()))
            })
            .collect();
        let available: f64 = matches.iter().map(|i| i.quantity).sum();
        // Quantity arithmetic is meaningful only for matching units; mixed units are surfaced
        // as a review warning instead of being silently treated as interchangeable.
        let units: HashSet<_> = matches.iter().map(|i| i.unit.as_str()).collect();
        let mixed = units.len() > 1;
        let missing = if mixed {
            0.0
        } else {
            (need.quantity - available).max(0.0)
        };
        let row = json!({"name":need.name, "spec":need.spec, "required":need.quantity,
            "available":available, "missing":missing, "unit":units.iter().next().copied().unwrap_or(""),
            "mixedUnits":mixed, "itemIds":matches.iter().map(|i| &i.id).collect::<Vec<_>>()});
        if missing > 0.0 || mixed || matches.is_empty() {
            shortages.push(row.clone());
        }
        requirements.push(row);
    }
    Ok(
        json!({"status":"checked", "experimentId":id, "requirements":requirements, "shortages":shortages,
        "ready":shortages.is_empty()}),
    )
}

fn undo(path: &Path, change_id: &str, operator: &str) -> Result<Value, AppError> {
    let _lock = FileLock::acquire()?;
    let mut data = load_nolock(path)?;
    let index = data
        .changes
        .iter()
        .position(|c| c.id == change_id)
        .ok_or_else(|| validation(format!("change 不存在: {change_id}")))?;
    if data.changes[index].undone_by.is_some() {
        return Err(validation("该变更已撤销"));
    }
    if data.changes[index].kind == "undo" {
        return Err(validation("不能再次撤销 undo 记录"));
    }
    // Only the latest active mutation may be undone, so an old snapshot cannot clobber later edits.
    let last_active = data
        .changes
        .iter()
        .rposition(|c| c.undone_by.is_none())
        .ok_or_else(|| validation("没有可撤销变更"))?;
    if index != last_active {
        return Err(validation("只能撤销最近一次未撤销变更"));
    }
    if operator.trim().is_empty() {
        return Err(validation("operator 不能为空"));
    }
    let base_revision = data.revision;
    let before = snapshot(&data);
    let mut restored = (*data.changes[index].before).clone();
    restored.revision = data.revision;
    restored.changes = data.changes.clone();
    data = restored;
    data.revision = data
        .revision
        .checked_add(1)
        .ok_or_else(|| validation("revision 溢出"))?;
    let id = format!(
        "chg_{}",
        &uuid::Uuid::new_v4().to_string().replace("-", "")[..16]
    );
    let target = data
        .changes
        .iter_mut()
        .find(|c| c.id == change_id)
        .expect("change retained");
    target.undone_by = Some(id.clone());
    let after = snapshot(&data);
    data.changes.push(Change {
        id: id.clone(),
        kind: "undo".into(),
        operator: operator.to_string(),
        timestamp: now(),
        base_revision,
        result_revision: data.revision,
        before,
        after,
        undone_by: None,
        extra: Extra::new(),
    });
    validate(&data)?;
    // Snapshot, compensating change and undo marker are persisted together, once.
    write(path, &data)?;
    Ok(
        json!({"status":"undone", "changeId":id, "undoneChangeId":change_id, "revision":data.revision}),
    )
}

/// 变更元信息（不含 before/after 快照）。
///
/// `lab get --kind all` 会把整条 `changes` 链连同每条记录的两份完整台账快照一起返回，
/// 返回体随历史线性膨胀（2 × 变更次数 × 台账体积）。历史列表只需要元信息，
/// 故单独提供本子命令。
fn changes(data: &LabData, limit: Option<usize>) -> Result<Value, AppError> {
    let limit = limit.unwrap_or(DEFAULT_CHANGES_LIMIT);
    if limit == 0 {
        return Err(validation("limit 必须大于 0"));
    }
    let rows: Vec<Value> = data
        .changes
        .iter()
        .rev()
        .take(limit)
        .map(|change| {
            json!({
                "id": change.id,
                "kind": change.kind,
                "operator": change.operator,
                "timestamp": change.timestamp,
                "baseRevision": change.base_revision,
                "resultRevision": change.result_revision,
                "undoneBy": change.undone_by,
            })
        })
        .collect();
    Ok(json!({
        "status": "listed",
        "revision": data.revision,
        "total": data.changes.len(),
        "changes": rows,
    }))
}

fn get(data: &LabData, kind: Option<&str>, id: Option<&str>) -> Result<Value, AppError> {
    let kind = kind.unwrap_or("all");
    match (kind, id) {
        ("all", None) => Ok(serde_json::to_value(data).map_err(AppError::Json)?),
        ("all", Some(_)) => Err(validation("get --kind all 不接受 --id")),
        ("unit", Some(id)) => serde_json::to_value(
            data.units
                .iter()
                .find(|u| u.id == id)
                .ok_or_else(|| validation(format!("unit 不存在: {id}")))?,
        )
        .map_err(AppError::Json),
        ("item", Some(id)) => {
            for unit in &data.units {
                if let Ok(item) = find_item(data, &unit.id, id) {
                    return Ok(json!({"unitId":unit.id, "item":item}));
                }
            }
            Err(validation(format!("item 不存在: {id}")))
        }
        (_, None) => Err(validation("get --kind 必须与 --id 一起使用")),
        _ => {
            let values = match kind {
                "building" => serde_json::to_value(&data.buildings).map_err(AppError::Json)?,
                "floor" => serde_json::to_value(&data.floors).map_err(AppError::Json)?,
                "room" => serde_json::to_value(&data.rooms).map_err(AppError::Json)?,
                "experiment" => serde_json::to_value(&data.experiments).map_err(AppError::Json)?,
                "source" => serde_json::to_value(&data.sources).map_err(AppError::Json)?,
                "standard-ref" => {
                    serde_json::to_value(&data.standard_refs).map_err(AppError::Json)?
                }
                "layer" => {
                    let mut layers = Vec::new();
                    for unit in &data.units {
                        for layer in &unit.layers {
                            layers.push(json!({"unitId":unit.id, "layer":layer}));
                        }
                    }
                    serde_json::to_value(layers).map_err(AppError::Json)?
                }
                _ => return Err(validation(format!("未知 kind: {kind}"))),
            };
            let values = values.as_array().expect("array");
            serde_json::to_value(values.iter().find(|v| v["id"].as_str() == id).ok_or_else(
                || validation(format!("{kind} 不存在: {}", id.expect("id required"))),
            )?)
            .map_err(AppError::Json)
        }
    }
}

pub fn run(command: LabSubcommand, _output: OutputMode) -> Result<(), AppError> {
    let path = lab_path();
    let result = match command {
        LabSubcommand::Init => init(&path),
        LabSubcommand::Get { kind, id } => {
            read().and_then(|data| get(&data, kind.as_deref(), id.as_deref()))
        }
        LabSubcommand::Export { file } => {
            let data = read()?;
            if let Some(file) = file {
                let target = resolve_input_path(Path::new(&file), true)?;
                let same_file = target == path || {
                    #[cfg(windows)]
                    {
                        target
                            .to_string_lossy()
                            .eq_ignore_ascii_case(&path.to_string_lossy())
                    }
                    #[cfg(not(windows))]
                    {
                        false
                    }
                };
                if same_file {
                    return Err(validation("导出路径不能覆盖台账"));
                }
                fs::create_dir_all(
                    target
                        .parent()
                        .ok_or_else(|| validation("导出路径无父目录"))?,
                )?;
                atomic_write_json(&target, &data)?;
                Ok(
                    json!({"status":"exported", "path":target.display().to_string(), "revision":data.revision}),
                )
            } else {
                Ok(serde_json::to_value(data).map_err(AppError::Json)?)
            }
        }
        LabSubcommand::Import { file, dry_run } => import(&path, &file, dry_run),
        LabSubcommand::Apply { plan } => apply(&path, &plan),
        LabSubcommand::UnitUpsert { unit, operator } => {
            let unit: Unit = serde_json::from_value(parse_input(&unit, "unit")?)
                .map_err(|e| validation(format!("非法 unit: {e}")))?;
            let _lock = FileLock::acquire()?;
            let mut data = load_nolock(&path)?;
            let result = commit_unit(&mut data, &path, unit, &operator)?;
            Ok(result)
        }
        LabSubcommand::ItemUpsert {
            item,
            unit_id,
            operator,
        } => {
            let item: Item = serde_json::from_value(parse_input(&item, "item")?)
                .map_err(|e| validation(format!("非法 item: {e}")))?;
            let item_id = item.id.clone();
            item_mutation(&path, &unit_id, &item_id, Some(item), &operator)
        }
        LabSubcommand::ItemDelete {
            unit_id,
            item_id,
            operator,
        } => item_mutation(&path, &unit_id, &item_id, None, &operator),
        LabSubcommand::CheckExperiment { experiment_id } => {
            read().and_then(|data| check_experiment(&data, &experiment_id))
        }
        LabSubcommand::Undo {
            change_id,
            operator,
        } => undo(&path, &change_id, &operator),
        LabSubcommand::Changes { limit } => read().and_then(|data| changes(&data, limit)),
    }?;
    // Stable compact JSON, one object per invocation, regardless of global text/json mode.
    println!(
        "{}",
        serde_json::to_string(&result).map_err(AppError::Json)?
    );
    Ok(())
}
