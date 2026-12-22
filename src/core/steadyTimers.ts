/**
 * Timers that keep time while the page isn't visible. A hidden page's own timers run once a second,
 * and after some minutes once a minute, which would slow an upload to a crawl. A worker's timers
 * aren't slowed, so while the page is hidden and `needed()` says there's work, setTimeout runs on one.
 * (Only for the Android app, where a service keeps the app itself going: see KeepGoing.java.)
 */
interface Host {
  setTimeout: (fn: (...a: any[]) => void, ms?: number, ...a: any[]) => any;
  clearTimeout: (id?: any) => void;
}
export function steadyTimers(needed: () => boolean, host: Host = window as any, make: () => Worker = plainWorker) {
  const real = host.setTimeout.bind(host), clear = host.clearTimeout.bind(host);
  const waiting = new Map<number, () => void>();
  let seq = 2 ** 40; // far from the browser's own numbers
  let worker: Worker | null | undefined;
  const start = () => {
    try {
      const w = make();
      w.onmessage = (e: MessageEvent<number>) => {
        const run = waiting.get(e.data);
        waiting.delete(e.data);
        run?.();
      };
      w.onerror = () => {
        // The ordinary, slower timers from here on; nothing that was waiting is lost.
        worker = null;
        const all = [...waiting.values()];
        waiting.clear();
        for (const run of all) real(run, 0);
      };
      return w;
    } catch {
      return null;
    }
  };
  host.setTimeout = (fn, ms = 0, ...a) => {
    if (typeof fn !== "function" || !needed()) return real(fn, ms, ...a);
    if (worker === undefined) worker = start();
    if (!worker) return real(fn, ms, ...a);
    const id = ++seq;
    waiting.set(id, () => fn(...a));
    worker.postMessage([id, ms]);
    return id;
  };
  host.clearTimeout = (id) => {
    if (!waiting.delete(id)) clear(id);
  };
}
function plainWorker() {
  const src = "onmessage=function(e){setTimeout(function(){postMessage(e.data[0])},e.data[1])}";
  return new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
}
