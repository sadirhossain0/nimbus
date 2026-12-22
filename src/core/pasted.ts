/**
 * Names for pasted files. A copied picture or a screenshot reaches the page as "image.png" every
 * time, so it's named by when it was pasted; a file copied in Explorer or Finder keeps its name.
 */
export function pastedFiles(list: File[], now = new Date()): File[] {
  const p = (n: number) => String(n).padStart(2, "0");
  const when = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} at ${p(now.getHours())}.${p(now.getMinutes())}.${p(now.getSeconds())}`;
  let n = 0;
  return list.map((f) => {
    if (f.name && !/^image\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(f.name)) return f;
    const ext = /\.(\w+)$/.exec(f.name)?.[1].toLowerCase() || f.type.split("/")[1]?.replace("jpeg", "jpg").replace(/\+.*/, "") || "png";
    n++;
    return new File([f], `Pasted ${when}${n > 1 ? ` (${n})` : ""}.${ext}`, { type: f.type, lastModified: f.lastModified });
  });
}
