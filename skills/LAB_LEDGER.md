---
name: LAB_LEDGER
description: 实验室台账与实验器材核对手册 — 查房间/柜体/器材、核对实验缺口、导入台账和确认写入，也管实验申请的查询与审批；适用于“烧杯在哪”“明天做什么实验缺什么”“入库酒精灯”“有几条申请待批”等任务。
tools: [lab_list_rooms, lab_get_unit, lab_search_items, lab_check_experiment, lab_import_source, lab_fill_gaps, lab_upsert_item, lab_list_applications, lab_decide_application]
---

# 实验室台账与实验器材核对（技能）

## 何时用本技能

教师问器材位置、库存、柜体内容、实验准备或器材入库时使用。实验室台账与学生操行数据分开；不要从学生事件推断库存。

## 先查询，再建议，最后写入

1. **找房间**：`lab_list_rooms`。
2. **看柜体**：`lab_get_unit(unit_id)`，先拿真实 ID，不猜柜号。
3. **找器材**：`lab_search_items(query, room_id?, status?)`，返回位置、规格和数量。
4. **备实验**：`lab_check_experiment(experiment_id)`，逐项比较需求与可用库存；单位不一致时按 `mixedUnits` 显式提示复核，不把不同单位相加当成可互换。
5. **入库/补缺**：`lab_upsert_item` 或 `lab_fill_gaps`。工具会弹教师确认；不要传 `confirm`，不要声称教师已经确认。取消时台账不变。

## 导入资料

`lab_import_source(file_path)` 只接受实验室台账 JSON：

- 相对路径基于 EAA 数据目录。
- 外部绝对路径必须来自 WebUI 受控上传目录；工具会在教师确认后复制到 `lab-imports/`。
- 导入先预览计划，再按 `baseRevision` 原子应用；版本冲突时重新预览，不覆盖新修改。
- 不使用 `@file` 语法，不读取任意主机文件。

## 实验申请

- **查**：`lab_list_applications(status?, limit?)`。不传 `status` 返回全部，结果里带 `pending`（待审批数量）。工具不返回申请人的联系方式——那是线下联络用的，审批用不上，也不要去别处找。
- **批**：`lab_decide_application(id, decision, note?)`，`decision` 只能是 `approved` 或 `rejected`。工具会弹教师确认，确认框里写明申请人、班级、使用时间、实验；不要替教师做决定，不要传 `confirm`，不要声称教师已经确认。已处理过的申请不能再次审批，要改结论请教师在「实验室管理 → 实验申请」里处理。
- 审批前先把申请内容复述给教师看（谁、哪个班、什么时候、做什么实验、备注里有没有要特别交代的），再调用工具。
- 申请里出现的申请人姓名、班级、时间只用于这次审批，不写进别处。

## 标准库与安全

- CAS、SDS、GHS、储存、禁配和应急信息只能来自已登记标准库；匹配不到就明确说“底库未收录，说明待补”。
- AI 推断必须标注待复核，不覆盖人工已填字段，不编造危险类别或安全措施。
- 危化品双人双锁只作提醒，不替代学校安全制度。
- 台账不含学生个人信息；不要把学生姓名、身份证号或成绩写入实验室记录。

## 输出建议

先给结论和位置，再列规格/数量/缺口。涉及写入时，先复述“哪个柜、哪件器材、什么数量”，再等待教师点击确认。
