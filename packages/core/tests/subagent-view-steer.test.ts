// Steer attribution `from` variant: user-originated steers read
// `[steer from user]`; default/from=parent keeps `[steer from parent]`
// byte-identically.
import { describe, it, expect } from "vitest";
import { formatSteerText, STEER_FROM_PARENT_PREFIX, STEER_FROM_USER_PREFIX } from "../src/agents/steer.js";
import { createAgentRegistry } from "../src/agents/registry.js";
import type { ModelClient } from "../src/ports/model-client.js";
import type { AgentRoleProfile } from "../src/agents/roster.js";

describe("steer 归属 from 变体", () => {
  it("缺省/from=parent 仍用 [steer from parent]（既有字节不变）", () => {
    expect(formatSteerText("x")).toBe(`${STEER_FROM_PARENT_PREFIX}\nx`);
    expect(formatSteerText("x", "parent")).toBe(`${STEER_FROM_PARENT_PREFIX}\nx`);
  });
  it("from=user 用 [steer from user]", () => {
    expect(STEER_FROM_USER_PREFIX).toBe("[steer from user]");
    expect(formatSteerText("y", "user")).toBe("[steer from user]\ny");
  });
  it("registry.steer 的 from 参数把归属文案传给 child 的 steering drain", async () => {
    const inputs: string[] = [];
    const model: ModelClient = {
      async generate(input) {
        for (const m of input.messages) if (m.role === "user") inputs.push(m.content);
        return { role: "assistant", content: "done" };
      },
    };
    const registry = createAgentRegistry({ maxConcurrent: 1, hardCap: 2, childTurns: 2, graceTools: [] });
    const role: AgentRoleProfile = { id: "r", description: "d", systemPrompt: "s", toolNames: [] };
    const spawned = registry.spawn({
      model, allTools: [], role, prompt: "go",
    });
    // steer before the child runs its first model call (queued/running)
    registry.steer(spawned.id, "hello", "user");
    await registry.awaitAgents({ ids: [spawned.id], mode: "all" });
    expect(inputs.some((c) => c === "[steer from user]\nhello")).toBe(true);
  });
});
