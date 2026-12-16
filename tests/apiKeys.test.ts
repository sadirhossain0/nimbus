// The API ID / hash checks and the "paste anything" finder used by the first-run guide.
let failed = 0;
const ok = (c: unknown, m: string) => { if (c) console.log("ok  ", m); else { failed++; console.log("FAIL", m); } };

(async () => {
  const k = await import("../src/core/apiKeys");
  const H = "0123456789abcdef0123456789abcdef";
  ok(k.builtInKeys() === null, "no built-in key in a build without the secrets");
  ok(k.validApiId("1234567") && k.validApiId(" 24681357 "), "API IDs: digits, spaces trimmed");
  ok(!k.validApiId("12a") && k.validApiId("123") && !k.validApiId("12345678901") && !k.validApiId(""), "…not letters, empty or too long; short is left to Telegram");
  ok(k.validApiHash(H) && k.validApiHash(H.toUpperCase()), "API hash: 32 hex, any case");
  ok(!k.validApiHash(H.slice(1)) && !k.validApiHash(H.slice(0, 31) + "g"), "…not 31 characters, not a g");
  ok(k.apiIdProblem("") === "" && k.apiIdProblem("1234567") === "", "no complaint for empty or right");
  ok(/only digits/.test(k.apiIdProblem("12a4567")), "letters in the ID are explained");
  ok(/32 characters; this has 31/.test(k.apiHashProblem(H.slice(1))), "a short hash says how long it is");
  ok(/a–f/.test(k.apiHashProblem(H.slice(0, 31) + "z")), "a wrong letter in the hash is explained");

  // Pasting the my.telegram.org page (both values, labelled).
  const page = `App configuration\nApp api_id:\n2040123\nApp api_hash:\n${H}\nApp title: Nimbus\nShort name: nimbus\nAvailable MTProto servers\nTest configuration: 149.154.167.40:443\nProduction configuration: 149.154.167.50:443\nPublic keys: -----BEGIN RSA PUBLIC KEY-----`;
  let f = k.findApiKeys(page);
  ok(f.apiId === "2040123" && f.apiHash === H, "the whole page: both found (not the server addresses)");
  f = k.findApiKeys(`api_id = 99887766, api_hash = "${H.toUpperCase()}"`);
  ok(f.apiId === "99887766" && f.apiHash === H, "code-style labels; hash lower-cased");
  f = k.findApiKeys(` ${H} `);
  ok(!f.apiId && f.apiHash === H, "just a hash");
  f = k.findApiKeys("1234567");
  ok(f.apiId === "1234567" && !f.apiHash, "just an ID");
  f = k.findApiKeys(`${H} 1234567`);
  ok(f.apiId === "1234567" && f.apiHash === H, "both, unlabelled");
  f = k.findApiKeys("call +8801712345678 or 1234567 or 7654321");
  ok(!f.apiId, "two candidate numbers: no guess");
  f = k.findApiKeys(`${H} ${H.replace("0", "1")}`);
  ok(!f.apiHash, "two candidate hashes: no guess");
  // The TV's phone remote turns line breaks into spaces for a one-line box.
  f = k.findApiKeys(page.replace(/\n/g, " "));
  ok(f.apiId === "2040123" && f.apiHash === H, "the whole page on one line: both found");
  // A one-line box that dropped the line breaks altogether.
  f = k.findApiKeys(page.replace(/\n/g, ""));
  ok(f.apiId === "2040123" && f.apiHash === H, "the whole page with line breaks dropped: both found");
  f = k.findApiKeys("hello");
  ok(!f.apiId && !f.apiHash, "nothing in plain text");

  if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
  console.log("\nall passed");
})();
