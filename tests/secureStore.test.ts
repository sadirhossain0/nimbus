// Telegram login storage: moves into the system's protected store, never lost on the way.
const mem = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};
const vault = new Map<string, string>();
let setWorks = true;
(globalThis as any).window = {
  NimbusDesktop: {
    secure: {
      available: () => true,
      get: (n: string) => vault.get(n) ?? null,
      set: (n: string, v: string) => (setWorks ? (vault.set(n, v), true) : false),
      remove: (n: string) => void vault.delete(n),
    },
  },
};

let failed = 0;
const ok = (c: unknown, m: string) => { if (c) console.log("ok  ", m); else { failed++; console.log("FAIL", m); } };

(async () => {
  const { readSecret, writeSecret, removeSecret, secureKind } = await import("../src/core/secureStore");
  const K = "nimbus-telegram";
  ok(secureKind() === "system", "desktop store is used when available");

  // An older version left the login in localStorage.
  mem.set(K, '{"session":"old"}');
  setWorks = false;
  ok(readSecret(K) === '{"session":"old"}' && mem.has(K) && !vault.has(K), "store refuses to write: login stays where it was");
  setWorks = true;
  ok(readSecret(K) === '{"session":"old"}', "next start reads it");
  ok(!mem.has(K) && vault.get(K) === '{"session":"old"}', "…and moves it into the protected store");
  ok(readSecret(K) === '{"session":"old"}', "read again from the protected store");

  writeSecret(K, '{"session":"new"}');
  ok(vault.get(K) === '{"session":"new"}' && !mem.has(K), "a new login goes to the protected store only");

  // Both copies exist (an older version ran meanwhile): the protected one wins, the plain one is removed.
  mem.set(K, '{"session":"stale"}');
  ok(readSecret(K) === '{"session":"new"}' && !mem.has(K), "a stray plain copy is removed, protected copy kept");

  removeSecret(K);
  ok(readSecret(K) === null && !vault.has(K) && !mem.has(K), "sign out removes it everywhere");

  setWorks = false;
  writeSecret(K, '{"session":"x"}');
  ok(mem.get(K) === '{"session":"x"}', "store failing to write: falls back to localStorage, login not lost");

  console.log(failed ? `\n${failed} failed` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
