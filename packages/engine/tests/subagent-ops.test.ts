import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentDriver } from "../src/driver/agent-driver.js";
import { createSubagentTracker } from "../src/driver/subagent-tracker.js";
import { createJsonlSessionStore } from "@wudao-org/core";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "subops-")); });
afterEach(async () => { try { await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch { /* raced */ } });

const model = { async generate() { return { role: "assistant" as const, content: "x" }; } };

describe("driver subagentHistory / subagentSteer", () => {
  it("subagentHistory 读 sidechain 并投影（user/assistant 条目）", async () => {
    const tracker = createSubagentTracker();
    const store = createJsonlSessionStore(join(root, ".wudao", "sessions"));
    await store.appendSidechain("s1", { role: "user", content: "brief" });
    await store.appendSidechain("s1", { role: "assistant", content: "answer" });
    tracker.track({ id: "bg-1", role: "coder", description: "d", sessionId: "s1" });
    const driver = createAgentDriver({ model, tools: [], systemPrompt: "s", workspaceRoot: root, subagentTracker: tracker } as never);
    const r = await driver.subagentHistory("bg-1");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.entries.some((e) => e.kind === "user" && e.text === "brief")).toBe(true);
      expect(r.entries.some((e) => e.kind === "assistant" && e.text === "answer")).toBe(true);
      expect(r.cursor).toBe(2);
    }
    driver.dispose();
  });
  it("subagentSteer 未知 id → ok:false", async () => {
    const tracker = createSubagentTracker();
    const driver = createAgentDriver({ model, tools: [], systemPrompt: "s", workspaceRoot: root, subagentTracker: tracker } as never);
    const r = await driver.subagentSteer("nope", "x");
    expect(r.ok).toBe(false);
    driver.dispose();
  });
  it("subagentSteer 运行中 → steered（走 tracker 的 steer 回调）", async () => {
    const tracker = createSubagentTracker();
    const seen: string[] = [];
    tracker.track({ id: "bg-1", role: "coder", description: "d", sessionId: "s1", steer: (t) => seen.push(t) });
    const driver = createAgentDriver({ model, tools: [], systemPrompt: "s", workspaceRoot: root, subagentTracker: tracker } as never);
    const r = await driver.subagentSteer("bg-1", "go");
    expect(r).toEqual({ ok: true, mode: "steered" });
    expect(seen).toEqual(["go"]);
    driver.dispose();
  });
});

describe("withSettingsOps port surface (settingsProbeDraft precedent)", () => {
  it("wrapped port exposes subagentHistory / subagentSteer and they reach the driver", async () => {
    const { withSettingsOps } = await import("../src/driver/settings-ops.js");
    const tracker = createSubagentTracker();
    const seen: string[] = [];
    tracker.track({ id: "bg-1", role: "coder", description: "d", sessionId: "s1", steer: (t) => seen.push(t) });
    const driver = createAgentDriver({ model, tools: [], systemPrompt: "s", workspaceRoot: root, subagentTracker: tracker } as never);
    const port = withSettingsOps(driver, { workspaceRoot: root, env: { WUDAO_GLOBAL_HOME: root } });
    expect(typeof port.subagentHistory).toBe("function");
    expect(typeof port.subagentSteer).toBe("function");
    const hist = (await port.subagentHistory!("bg-1")) as { ok: boolean };
    expect(hist.ok).toBe(true);
    const steer = (await port.subagentSteer!("bg-1", "go")) as { ok: boolean; mode?: string };
    expect(steer).toEqual({ ok: true, mode: "steered" });
    expect(seen).toEqual(["go"]);
    driver.dispose();
  });
});
