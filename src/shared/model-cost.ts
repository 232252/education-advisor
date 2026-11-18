// =============================================================
// shared/model-cost — 目录标价单位换算(单一来源)
// batch97: pi-ai/dsh 目录 cost 是美元/百万 token(calculateCost 再除以
// 1e6);ModelInfo/DshCatalogModel 的 costPer* 是每 token,界面会再乘回
// 百万。不除的话 $0.30 会显示成 $300000。
// pi-ai(model-utils/model-fetch)与 dsh 目录(dsh-model-catalog)共用;
// dsh 目录须保持轻依赖(不拉 settings-service/electron),故放 shared。
// =============================================================

/** 美元/百万 token → 美元/每 token;非有限值回退 0(防呆)。 */
export function catalogUsdPerMillionToPerToken(rate: number): number {
  return Number.isFinite(rate) ? rate / 1_000_000 : 0
}
