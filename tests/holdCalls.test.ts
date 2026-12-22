// Using a Telegram client before it's connected: calls wait, then go ahead or fail. Run with: npm test
import { holdCalls } from "../src/core/holdCalls";

let failed = 0;
const ok = (c: unknown, m: string) => {
  if (c) console.log("ok  ", m);
  else { failed++; console.log("FAIL", m); }
};
const tick = () => new Promise((r) => setTimeout(r, 5));
const fake = () => {
  const calls: string[] = [];
  return { calls, invoke: async (r: string) => (calls.push(r), `answer ${r}`), getSender: async (dc: number) => (calls.push(`sender ${dc}`), dc) };
};

{
  const c = fake();
  let up!: () => void;
  const link = holdCalls(c, async (invoke) => {
    await invoke("state");
    await new Promise<void>((r) => (up = r));
  });
  const list = c.invoke("list");
  const sender = c.getSender(2);
  await tick();
  ok(c.calls.join() === "state", "only the connecting itself goes out before the connection is up");
  up();
  await link;
  ok((await list) === "answer list" && (await sender) === 2, "waiting calls go ahead once it's up");
  ok((await c.invoke("later")) === "answer later", "later calls go straight through");
}
{
  const c = fake();
  const link = holdCalls(c, async () => { await tick(); throw new Error("timeout"); });
  const said = await c.invoke("list").catch((e: Error) => e.message);
  await link.catch(() => {});
  ok(said === "timeout" && !c.calls.length, "waiting calls fail with the connection's error");
  ok((await c.invoke("again")) === "answer again", "calls after a failed connect go through (reconnecting)");
}
if (failed) process.exit(1);
