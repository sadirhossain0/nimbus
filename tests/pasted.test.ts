import { pastedFiles } from "../src/core/pasted";
let failed = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  console.log(g === w ? `ok   ${m}` : `FAIL ${m}\n  want ${w}\n  got  ${g}`);
  if (g !== w) failed++;
};
const f = (name: string, type = "image/png") => new File(["x"], name, { type, lastModified: 5 });
const at = new Date(2026, 0, 5, 9, 3, 7);
const names = (l: File[]) => pastedFiles(l, at).map((x) => x.name);
eq(names([f("image.png")]), ["Pasted 2026-01-05 at 09.03.07.png"], "a copied picture is named by when it was pasted");
eq(names([f("image.png"), f("image.png")]), ["Pasted 2026-01-05 at 09.03.07.png", "Pasted 2026-01-05 at 09.03.07 (2).png"], "two at once get different names");
eq(names([f("Budget.xlsx", "application/x"), f("Image of a cat.png")]), ["Budget.xlsx", "Image of a cat.png"], "copied files keep their names");
eq(names([f("", "image/jpeg")]), ["Pasted 2026-01-05 at 09.03.07.jpg"], "no name: the ending comes from its type");
const [r] = pastedFiles([f("image.png")], at);
eq([r.type, r.size], ["image/png", 1], "type and content are kept");
if (failed) process.exit(1);
