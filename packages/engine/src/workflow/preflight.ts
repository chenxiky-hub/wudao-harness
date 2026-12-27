// M56 §5 — route preflight (a reference harness crates/workflow/fleet_preflight.rs).
// Everything that must be true for a spawn/step is frozen and checked WHERE
// THE RUN IS ADMITTED, not discovered at the first API call:
//   provider configured  the provider profile resolves (name, baseUrl);
//   key present          the key POOL is non-empty, or the selected
//                        provider's credentials-file entry (M63 §B review
//                        R1) — decided locally from configuration, no live
//                        probe ("a preflight that hits the network would
//                        spend money and leak the fact of the run before the
//                        operator's gates have even been evaluated");
//   model in profile     the model is one the provider's switchable set
//                        actually contains (profile defaults + the env
//                        override — exactly what resolveProviderConfig would
//                        pick from, so admission never contradicts routing);
//   budget remaining     the shared budget has tokens left BEFORE any spend.
// All pure values: env + numbers + the credentials file in, refusals out.
// Failures refuse fast with clear reasons; the engine turns a refusal into
// a preflight-refused task failure with ZERO model calls.


import { providerPort } from "../ports/provider-port.js";
import type { EffectiveProfile, ProviderSelection } from "../ports/provider-port.js";
import { availableModels } from "../commands/model.js";
// Review R1 (M63 §B): the credentials-file fallback — admission must pass
// for file-only-key users exactly like routing does.
import { readCredentialsFileSync } from "../services/credentials.js";
import { envSelectedProvider } from "../driver/settings-ops.js";

export type PreflightCheckId = "provider" | "key" | "model" | "budget";

export interface RoutePreflightCheck {
  readonly id: PreflightCheckId;
  readonly ok: boolean;
  readonly detail: string;
}

export interface RoutePreflightResult {
  readonly ok: boolean;
  /** One clear reason per failing check (empty = admitted). */
  readonly refusals: readonly string[];
  readonly checks: readonly RoutePreflightCheck[];
  /** The canonical wire model the spawn must use (resolved, not the file's
   *  spelling) — undefined when the route itself did not resolve. */
  readonly model: string | undefined;
  readonly provider: string | undefined;
}

export interface RoutePreflightInput {
  readonly env?: NodeJS.ProcessEnv;
  /** Explicit provider selection (CLI flags), like resolveProviderConfig. */
  readonly selection?: ProviderSelection;
  /** The model the spawn would use; default = the resolved config's model. */
  readonly model?: string;
  /** Budget tokens remaining right now (admission-time snapshot). */
  readonly budgetRemaining: number;
  /** Budget total (display only in the refusal reason). */
  readonly budgetTotal?: number;
  /** Provider management (T5 / R-W1): the registry's effective view, threaded
   *  by the workflow path so the provider check resolves a registry custom
   *  exactly as the run's own resolution did (the run.ts threading). Absent =
   *  builtin-only, byte-identical historical behavior. */
  readonly providers?: ReadonlyMap<string, EffectiveProfile>;
}

/** Check a route at admission. Local-only: env + numbers, no clock/fs/network. */
export function routePreflight(input: RoutePreflightInput): RoutePreflightResult {
  const env = input.env ?? process.env;
  const checks: RoutePreflightCheck[] = [];

  // Review R1 (M63 §B): the credentials file joins resolution as the
  // fallback key source (env still wins) — one read, both key checks.
  const credentials = readCredentialsFileSync(env);

  // 1) provider configured (unknown names/baseUrl gaps refuse, never throw).
  let model: string | undefined;
  let provider: string | undefined;
  let resolvedOk = false;
  try {
    // R3-T002：目录哨兵在此豁免——本函数自己的 model 检查是更细的守门
    // （不可用主模型 → 拒绝），解析层的哨兵若先抛会抢走这条检查的机会。
    const resolved = providerPort().resolveProviderConfigResult(env, { ...(input.selection ?? {}), allowEnvModelMismatch: true }, credentials, input.providers);
    if (resolved.ok) {
      resolvedOk = true;
      model = input.model ?? resolved.config.model;
      provider = resolved.config.provider;
      checks.push({ id: "provider", ok: true, detail: `${provider} · ${resolved.config.baseURL}` });
    } else {
      checks.push({ id: "provider", ok: false, detail: resolved.reason });
    }
  } catch (err) {
    checks.push({ id: "provider", ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  // 2) key present (the env POOL, or the selected provider's credentials-file
  //    entry — the same source resolution just used, so admission never
  //    contradicts routing for a file-only-key user).
  const pool = providerPort().parseApiKeyPool(env);
  const fileKey = (credentials[envSelectedProvider(env)] ?? "").trim() !== "";
  checks.push({
    id: "key",
    ok: pool.length > 0 || fileKey,
    detail: pool.length > 0
      ? `${pool.length} key(s) in the pool`
      : fileKey
        ? "key: credentials file"
        : "no API key present (WUDAO_API_KEY / WUDAO_API_KEYS, or ~/.wudao/.credentials.yaml)",
  });

  // 3) model in profile: only decidable when the route resolved.
  //    2026-12-27 provider 主权：回退链已退役——未编目模型不再被链「救」，
  //    如实拒绝（用户选了哪个模型就只用哪个模型）。
  if (resolvedOk && model !== undefined && provider !== undefined) {
    const switchable = availableModels(env).filter((c) => c.provider === provider);
    const known = switchable.some((c) => c.model === model);
    checks.push({
      id: "model",
      ok: known,
      detail: known
        ? `${model} is in the ${provider} profile set`
        : `model "${model}" is not in the ${provider} profile set (switchable: ${switchable.map((c) => c.model).join(", ")})`,
    });
  } else {
    checks.push({ id: "model", ok: true, detail: "not evaluated (provider unresolved)" });
  }

  // 4) budget remaining.
  checks.push({
    id: "budget",
    ok: input.budgetRemaining > 0,
    detail: input.budgetRemaining > 0
      ? `${input.budgetRemaining} tokens remaining`
      : `budget exhausted (${input.budgetRemaining} of ${input.budgetTotal ?? "?"} tokens remaining) — refusing before any spend`,
  });

  const refusals = checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`);
  return { ok: refusals.length === 0, refusals, checks, model, provider };
}
