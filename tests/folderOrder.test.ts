import { assemble } from "../src/core/meta";
import type { RawItem } from "../src/core/types";

let failed = 0;
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "ok  " : "FAIL"} ${m}`);
  if (!c) failed++;
};

const item = (id: number, p: string): RawItem => ({ src: "main", id, date: id, name: `f${id}.txt`, size: 1, mime: "text/plain", meta: { v: 1, p } as never, hasThumb: false });
const { folders } = assemble([item(1, "/Folder 10"), item(2, "/Folder 2"), item(3, "/Folder 1"), item(4, "/Folder 2/Part 11"), item(5, "/Folder 2/Part 3")]);
const want = ["/", "/Folder 1", "/Folder 2", "/Folder 2/Part 3", "/Folder 2/Part 11", "/Folder 10"];
ok(JSON.stringify(folders) === JSON.stringify(want), `folders in number order: ${JSON.stringify(folders)}`);

if (failed) {
  console.log(`${failed} failed`);
  process.exit(1);
}
