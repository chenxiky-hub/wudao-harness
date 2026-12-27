// 2026-12-27 subagent-view — the server half of the two subagent ops
// (PROTOCOL "subagentHistory" / "subagentSteer"). Mirrors the sideQuestion op
// test's three-gate shape: typed shape gates BEFORE the driver, optional-port
// clean refusal, verbatim relay; vaulting classification pinned by the
// vaulted-mirror census (subagentSteer vaulted, subagentHistory read).
// 全 mock，零文件系统。
import { describe, it, expect, afterEach } from "vitest";
import WebSocket from "ws";
import { createUiServer, type UiDriverPort, type UiServer } from "../src/index.js";

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  await wait();
  while (!(await cond())) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await wait();
  }
}

const servers: UiServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

function scriptedDriver(): UiDriverPort {
  return {
    subscribe: () => () => {},
    getStatus: () => ({ live: { reasoning: "", answer: "", busyTools: [] }, busy: false, mode: "default" }),
    getHistory: () => [],
    onHistory: () => () => {},
    onLoopEvent: () => () => {},
    submit: () => "started",
    interrupt: () => {},
    setMode: () => {},
    answerPermission: () => false,
    listSlashCommands: () => [],
    sessions: async () => [],
    resume: async () => ({ ok: true }),
    rewind: async () => "rewound",
    beginEdit: () => undefined,
    tree: async () => "(tree)",
    switchBranch: async () => "(branches)",
  };
}

interface Client {
  ws: WebSocket;
  frames: unknown[];
  open: Promise<void>;
}
const connect = (port: number): Client => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const frames: unknown[] = [];
  const open = new Promise<void>((resolve) => ws.once("open", resolve));
  ws.on("message", (m) => frames.push(JSON.parse(String(m))));
  return { ws, frames, open };
};
const result = (c: Client, id: number): { ok?: unknown; err?: string } | undefined =>
  (c.frames.find((f) => (f as { t?: string; id?: number }).t === "result" && (f as { id?: number }).id === id) ?? undefined) as
    | { ok?: unknown; err?: string }
    | undefined;

const authClient = async (server: UiServer): Promise<Client> => {
  const c = connect(server.port);
  await c.open;
  c.ws.send(JSON.stringify({ t: "auth", token: "t" }));
  await until(() => c.frames.some((f) => (f as { t?: string }).t === "history"), "initial replay");
  return c;
};

describe("2026-12-27 subagent-view — subagentHistory op", () => {
  it("passes the trimmed id to driver.subagentHistory verbatim; reply relays verbatim", async () => {
    const calls: string[] = [];
    const replyBody = { ok: true, entries: [{ kind: "user", text: "brief" }], cursor: 1 };
    const driver = {
      ...scriptedDriver(),
      subagentHistory: async (id: string) => {
        calls.push(id);
        return replyBody;
      },
    };
    const server = await createUiServer({ driver, token: "t" });
    servers.push(server);
    const c = await authClient(server);
    c.ws.send(JSON.stringify({ t: "op", id: 91, op: { op: "subagentHistory", id: " bg-1 " } }));
    await until(() => result(c, 91) !== undefined, "result");
    expect(result(c, 91)?.ok).toEqual(replyBody);
    expect(calls).toEqual(["bg-1"]);
    c.ws.close();
  });

  it("typed shape gate: a non-string / blank id is refused BEFORE the driver", async () => {
    const driver = { ...scriptedDriver(), subagentHistory: async () => { throw new Error("must not be called"); } };
    const server = await createUiServer({ driver, token: "t" });
    servers.push(server);
    const c = await authClient(server);
    c.ws.send(JSON.stringify({ t: "op", id: 92, op: { op: "subagentHistory", id: 42 } }));
    await until(() => result(c, 92) !== undefined, "bad id result");
    expect(result(c, 92)?.err).toContain("id");
    c.ws.send(JSON.stringify({ t: "op", id: 93, op: { op: "subagentHistory", id: "   " } }));
    await until(() => result(c, 93) !== undefined, "blank id result");
    expect(result(c, 93)?.err).toContain("id");
    c.ws.close();
  });

  it("a driver without the op errors cleanly (old driver degradation, never a close)", async () => {
    const server = await createUiServer({ driver: scriptedDriver(), token: "t" });
    servers.push(server);
    const c = await authClient(server);
    c.ws.send(JSON.stringify({ t: "op", id: 94, op: { op: "subagentHistory", id: "bg-1" } }));
    await until(() => result(c, 94) !== undefined, "unsupported result");
    expect(result(c, 94)?.err).toContain("not supported");
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
    c.ws.close();
  });
});

describe("2026-12-27 subagent-view — subagentSteer op", () => {
  it("passes the trimmed id + text to driver.subagentSteer verbatim; reply relays verbatim", async () => {
    const calls: [string, string][] = [];
    const driver = {
      ...scriptedDriver(),
      subagentSteer: async (id: string, text: string) => {
        calls.push([id, text]);
        return { ok: true, mode: "steered" };
      },
    };
    const server = await createUiServer({ driver, token: "t" });
    servers.push(server);
    const c = await authClient(server);
    c.ws.send(JSON.stringify({ t: "op", id: 95, op: { op: "subagentSteer", id: " bg-1 ", text: " go " } }));
    await until(() => result(c, 95) !== undefined, "result");
    expect(result(c, 95)?.ok).toEqual({ ok: true, mode: "steered" });
    expect(calls).toEqual([["bg-1", " go "]]);
    c.ws.close();
  });

  it("driver errors surface on the err channel (e.g. unknown id)", async () => {
    const driver = {
      ...scriptedDriver(),
      subagentSteer: async () => {
        throw new Error("steer failed: unknown subagent");
      },
    };
    const server = await createUiServer({ driver, token: "t" });
    servers.push(server);
    const c = await authClient(server);
    c.ws.send(JSON.stringify({ t: "op", id: 96, op: { op: "subagentSteer", id: "bg-1", text: "go" } }));
    await until(() => result(c, 96) !== undefined, "err result");
    expect(result(c, 96)?.err).toContain("steer failed");
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
    c.ws.close();
  });

  it("typed shape gate: non-string / blank id or text is refused BEFORE the driver", async () => {
    const driver = { ...scriptedDriver(), subagentSteer: async () => { throw new Error("must not be called"); } };
    const server = await createUiServer({ driver, token: "t" });
    servers.push(server);
    const c = await authClient(server);
    c.ws.send(JSON.stringify({ t: "op", id: 97, op: { op: "subagentSteer", id: 42, text: "go" } }));
    await until(() => result(c, 97) !== undefined, "bad id result");
    expect(result(c, 97)?.err).toContain("id");
    c.ws.send(JSON.stringify({ t: "op", id: 98, op: { op: "subagentSteer", id: "bg-1", text: "  " } }));
    await until(() => result(c, 98) !== undefined, "blank text result");
    expect(result(c, 98)?.err).toContain("text");
    c.ws.close();
  });

  it("a driver without the op errors cleanly (old driver degradation, never a close)", async () => {
    const server = await createUiServer({ driver: scriptedDriver(), token: "t" });
    servers.push(server);
    const c = await authClient(server);
    c.ws.send(JSON.stringify({ t: "op", id: 99, op: { op: "subagentSteer", id: "bg-1", text: "go" } }));
    await until(() => result(c, 99) !== undefined, "unsupported result");
    expect(result(c, 99)?.err).toContain("not supported");
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
    c.ws.close();
  });
});
