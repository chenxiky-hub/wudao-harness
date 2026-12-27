// 2026-12-27 provider 主权裁定（用户原话：「不允许降级，用户选了什么就用什么的」）
// ——settings 的 fallbackModel 回退链整体退役：不再挂到任何 provider 配置上。
// 本文件是退役钉：
//   ① fallbackModelRetiredNotice：settings 里写着 fallbackModel → 警告文案；
//      没有 → undefined（静默）。
//   ② routePreflight：未编目模型一律拒绝——不再被「fallback 链能救」的旧
//      语义放行（M62 fix M2 的旧行为已退役）。
//   ③ CLI 装配面：index.ts / workflow cli.ts 不再出现回退链装饰器接线
//      （源钉，防回归再挂链）。
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fallbackModelRetiredNotice } from "../src/misc-config.js";
import { routePreflight } from "../src/workflow/preflight.js";

const srcOf = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("2026-12-27 provider 主权 — fallbackModel 回退链退役", () => {
  it("① settings 里写着 fallbackModel → 返回退役警告（含「已退役」「已忽略」）；没有 → undefined", () => {
    const notice = fallbackModelRetiredNotice({ fallbackModel: ["kimi-code/k3-256k", "minimax-code/MiniMax-M3"] });
    expect(notice).toBeDefined();
    expect(notice).toContain("已退役");
    expect(notice).toContain("已忽略");
    expect(fallbackModelRetiredNotice({})).toBeUndefined();
    expect(fallbackModelRetiredNotice(undefined)).toBeUndefined();
  });

  it("② routePreflight：未编目主模型一律拒绝（旧「fallback 链路由」语义退役）", () => {
    const env = { WUDAO_API_KEY: "k", WUDAO_MODEL: " not-a-real-model " };
    const r = routePreflight({ env, budgetRemaining: 100_000, budgetTotal: 100_000 });
    expect(r.ok).toBe(false);
    expect(r.refusals.some((x) => x.includes("model:"))).toBe(true);
  });

  it("③ CLI 装配面不再挂回退链：index.ts / workflow cli.ts 零 decorateConfig / fallback-chain 引用", () => {
    for (const rel of ["../src/index.ts", "../src/workflow/cli.ts"]) {
      const src = srcOf(rel);
      expect(src).not.toContain("createFallbackChainDecorator");
      expect(src).not.toContain("parseFallbackModels");
      expect(src).not.toContain("parseFallbackChain");
      expect(src).not.toContain("fallback-chain");
    }
  });
});
