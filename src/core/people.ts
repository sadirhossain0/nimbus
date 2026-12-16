// People in photos: groups your photos by who's in them, on this device.
// Opt-in: the first time it's turned on, two small face models (about 10 MB) and the AI runtime
// (shared with photo search) are downloaded once. Then each photo's faces are found and described
// with 128 numbers, kept on this device only (IndexedDB). Faces with close numbers are the same person.
// Names and corrections stay on this device too: they're not in settings backups or shared spaces.
import { plainText } from "./plainError";
import { clear, createStore, del, entries, get, set } from "idb-keyval";
import { create } from "zustand";
import { FLAVOR, NS } from "../config";
import { indexable } from "./photoAI";
import { useLibrary } from "./library";
import { isNetworkOff } from "./offline";
import { aiPrefOn, fetchChecked, hasOrtRuntime, hex, ortGlueUrl, ortRuntime, removeOrtRuntime } from "./ortRuntime";
import { engineUrl, enginesBundled } from "./engines";
import { onLogout } from "./session";
import { addNameSource } from "./problems";
import { canPreview, previewUrl, thumbKey, thumbUrl } from "./thumbs";
import { quantize, type GFace, type Group, type Named, type QVec } from "./faceMath";
import type { CloudFile } from "./types";

// YuNet (face finder, MIT licence) and SFace (face describer, Apache 2.0), from the OpenCV model zoo.
const MODELS = {
  det: {
    path: "opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx",
    sha: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    size: 232_589,
  },
  rec: {
    path: "opencv/face_recognition_sface/resolve/3d7082438a6e4551e840c9b2bb60b71e8da4b524/face_recognition_sface_2021dec_int8.onnx",
    sha: "2b0e941e6f16cc048c20aee0c8e31f569118f65d702914540f7bfdc14048d78a",
    size: 9_896_933,
  },
};
const INDEX_VERSION = `yunet-2023mar+sface-2021dec-int8/1`;
/** About how much is downloaded the first time: the models, plus the runtime unless photo search already got it. */
export const PEOPLE_MODELS_MB = 10;

// Tests point this at local copies.
const host = () => localStorage.getItem(`${NS}-people-host`) || "https://huggingface.co/";

const faceStore = createStore(`${NS}-people`, "faces");
const nameStore = createStore(`${NS}-people-names`, "names");
const modelStore = createStore(`${NS}-people-models`, "models");
const PREFS = `${NS}-people`;

/** Faces smaller than this (pixels, in the small thumbnail) are looked at again in a sharper copy. */
const SMALL = 32;

export type PeoplePhase = "off" | "download" | "index" | "ready" | "error";
type StoredFace = { b: [number, number, number, number]; score: number; size: number } & QVec;
type Stored = { r: number; faces: StoredFace[] };
/** What the user said about someone: a name (may be empty), hidden or not, faces that are / aren't them. */
type NameRec = { name: string; hidden: boolean; yes: string[]; no: string[] };

export type PersonFace = { id: string; file: CloudFile; b: [number, number, number, number] };
export type Person = { pid: string; name: string; hidden: boolean; kept: boolean; faces: PersonFace[]; files: CloudFile[]; cover: PersonFace };

export const usePeople = create<{
  on: boolean;
  phase: PeoplePhase;
  got: number;
  size: number;
  done: number;
  total: number;
  error: string;
  groups: Group[];
  names: Record<string, NameRec>;
  /** Bumps whenever faces are added or removed, so views recompute. */
  rev: number;
}>(() => ({ on: aiPrefOn("people"), phase: "off", got: 0, size: 0, done: 0, total: 0, error: "", groups: [], names: {}, rev: 0 }));

export const peopleAvailable = () =>
  FLAVOR === "nimbus" && typeof WebAssembly === "object" && typeof Worker === "function" && typeof indexedDB === "object" && typeof OffscreenCanvas === "function";
export const peopleOn = () => usePeople.getState().on;

// ---- worker ----

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();

function call<T>(msg: any, transfer: Transferable[] = []): Promise<T> {
  const id = ++seq;
  return new Promise<T>((ok, no) => {
    waiting.set(id, { ok, no });
    worker!.postMessage({ ...msg, id }, transfer);
  });
}

function makeWorker() {
  const w = new Worker(new URL("./people.worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (e) => {
    const d = e.data;
    const h = waiting.get(d.id);
    if (!h) return;
    waiting.delete(d.id);
    if (d.error) h.no(new Error(d.error));
    else h.ok(d.out);
  };
  w.onerror = (e) => {
    for (const h of waiting.values()) h.no(new Error(e.message || "The face finder stopped"));
    waiting.clear();
  };
  return w;
}

/** A model's bytes: from this device if kept, else downloaded and checked. */
async function model(which: keyof typeof MODELS, progress: (got: number) => void): Promise<ArrayBuffer> {
  const m = MODELS[which];
  // Inside the app: read from there, nothing kept twice.
  if (!localStorage.getItem(`${NS}-people-host`) && (await enginesBundled())) {
    return fetchChecked(engineUrl("hf/" + m.path), m.sha, (got) => progress(got), m.size);
  }
  const kept = await get<ArrayBuffer>(which, modelStore).catch(() => undefined);
  if (kept && hex(await crypto.subtle.digest("SHA-256", kept)) === m.sha) return kept;
  const buf = await fetchChecked(host() + m.path, m.sha, (got) => progress(got), m.size);
  await set(which, buf, modelStore).catch(() => {});
  return buf;
}

// ---- index ----

const index = new Map<string, Stored>();
let loaded = false;
let starting: Promise<void> | null = null;
let gen = 0; // bumps on stop, so old loops end
const failed = new Set<string>();

async function loadIndex() {
  if (loaded) return;
  const meta = await get<string>("_meta", faceStore).catch(() => undefined);
  if (meta !== INDEX_VERSION) {
    await clear(faceStore).catch(() => {});
    await set("_meta", INDEX_VERSION, faceStore).catch(() => {});
  } else {
    for (const [k, v] of await entries<string, Stored>(faceStore).catch(() => [] as [string, Stored][])) if (k !== "_meta") index.set(k, v);
  }
  const names: Record<string, NameRec> = {};
  for (const [k, v] of await entries<string, NameRec>(nameStore).catch(() => [] as [string, NameRec][])) names[k] = v;
  usePeople.setState({ names });
  loaded = true;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function todo() {
  const files = useLibrary.getState().files.filter(indexable);
  const need = files.filter((f) => {
    const s = index.get(thumbKey(f));
    return (!s || s.r !== (f.rot || 0)) && !failed.has(thumbKey(f));
  });
  return { files, need };
}

async function prune() {
  const { backend, account } = useLibrary.getState();
  if (!backend || !account) return;
  const mine = `${backend.kind}:${account.id}:`;
  const keep = new Set(useLibrary.getState().files.filter((f) => !f.trashed && !f.vault).map(thumbKey));
  let gone = 0;
  for (const k of [...index.keys()]) {
    if (k.startsWith(mine) && !keep.has(k)) {
      index.delete(k);
      gone++;
      await del(k, faceStore).catch(() => {});
    }
  }
  if (gone) scheduleGroup();
}

async function readFaces(url: string) {
  const blob = await (await fetch(url)).blob();
  return call<{ w: number; h: number; faces: { b: [number, number, number, number]; score: number; size: number; v: Float32Array }[] }>({ op: "faces", blob });
}

async function indexLoop(my: number) {
  let pruned: unknown = null;
  let sinceGroup = 0;
  while (my === gen) {
    const lib = useLibrary.getState();
    const { files, need } = todo();
    usePeople.setState({ phase: need.length ? "index" : "ready", done: files.length - need.length, total: files.length });
    if (lib.files !== pruned && !lib.syncing && lib.account) {
      pruned = lib.files;
      await prune();
    }
    if (!need.length || isNetworkOff() || !lib.account) {
      if (sinceGroup) (sinceGroup = 0), scheduleGroup(0);
      await sleep(3000);
      continue;
    }
    const f = need.sort((a, b) => (b.taken || b.date) - (a.taken || a.date))[0];
    const key = thumbKey(f);
    const t0 = performance.now();
    try {
      const url = await thumbUrl(f);
      if (!url) throw new Error("no thumbnail");
      let found = await readFaces(url);
      // Small faces in the 320 px thumbnail: look again in a sharper copy (reads the photo once).
      if (found.faces.some((x) => x.size < SMALL) && canPreview(f) && !isNetworkOff()) {
        const big = await previewUrl(f).catch(() => null);
        if (big) found = await readFaces(big).catch(() => found);
      }
      if (my !== gen) return;
      const s: Stored = { r: f.rot || 0, faces: found.faces.map((x) => ({ b: x.b, score: x.score, size: x.size, ...quantize(x.v) })) };
      index.set(key, s);
      await set(key, s, faceStore).catch(() => {});
      if (s.faces.length && ++sinceGroup >= 25) (sinceGroup = 0), scheduleGroup(0);
    } catch {
      if (my !== gen) return;
      failed.add(key);
    }
    await sleep(Math.min(2000, Math.max(30, performance.now() - t0)));
  }
}

// ---- grouping ----

let groupTimer: ReturnType<typeof setTimeout> | null = null;
let grouping = false;
let again = false;

function scheduleGroup(ms = 400) {
  if (groupTimer) clearTimeout(groupTimer);
  groupTimer = setTimeout(() => void regroup(), ms);
}

async function regroup() {
  groupTimer = null;
  if (!worker) return;
  if (grouping) return void (again = true);
  grouping = true;
  try {
    const faces: GFace[] = [];
    for (const [key, s] of index) s.faces.forEach((f, i) => faces.push({ id: `${key}#${i}`, v: { q: f.q, s: f.s }, size: f.size, score: f.score }));
    const named: Named[] = Object.entries(usePeople.getState().names).map(([pid, n]) => ({ pid, yes: n.yes, no: n.no }));
    const groups = await call<Group[]>({ op: "group", faces, named });
    usePeople.setState((st) => ({ groups, rev: st.rev + 1 }));
  } catch {
    /* stopped */
  } finally {
    grouping = false;
    if (again) (again = false), scheduleGroup(0);
  }
}

// ---- on / off ----

function savePrefs(on: boolean) {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ on }));
  } catch {
    /* private mode */
  }
  usePeople.setState({ on });
}

export function startPeople(): Promise<void> {
  if (!peopleAvailable() || !usePeople.getState().on) return Promise.resolve();
  if (starting) return starting;
  const my = ++gen;
  starting = (async () => {
    try {
      usePeople.setState({ phase: "download", got: 0, size: 0, error: "" });
      const total = MODELS.det.size + MODELS.rec.size;
      let rt = { got: 0, size: (await hasOrtRuntime()) ? 0 : 21_600_000 };
      const got = { det: 0, rec: 0 };
      const show = () => usePeople.setState({ got: rt.got + got.det + got.rec, size: rt.size + total });
      const wasm = await ortRuntime((g, s) => ((rt = { got: g, size: s }), show()));
      const [det, rec] = await Promise.all([model("det", (g) => ((got.det = g), show())), model("rec", (g) => ((got.rec = g), show()))]);
      if (my !== gen) return;
      worker ??= makeWorker();
      await call({ op: "init", mjs: ortGlueUrl(), wasm, det, rec });
      if (my !== gen) return;
      await loadIndex();
      scheduleGroup(0);
      usePeople.setState({ phase: "index" });
      void indexLoop(my);
    } catch (e: any) {
      if (my !== gen) return;
      stopWorker();
      usePeople.setState({ phase: "error", error: isNetworkOff() ? "You're offline. People in photos finishes setting up once you're back online." : plainText(e) });
    }
  })();
  return starting;
}

function stopWorker() {
  gen++;
  worker?.terminate();
  worker = null;
  for (const h of waiting.values()) h.no(new Error("stopped"));
  waiting.clear();
  starting = null;
}

export async function setPeople(on: boolean) {
  savePrefs(on);
  if (on) {
    failed.clear();
    await startPeople();
  } else {
    stopWorker();
    usePeople.setState({ phase: "off" });
  }
}

/** Turn it off and delete the models, the faces, the names and (unless photo search uses it) the runtime. */
export async function removePeople() {
  savePrefs(false);
  stopWorker();
  index.clear();
  loaded = false;
  await clear(faceStore).catch(() => {});
  await clear(nameStore).catch(() => {});
  await clear(modelStore).catch(() => {});
  if (!aiPrefOn("photoai")) await removeOrtRuntime();
  usePeople.setState({ phase: "off", done: 0, total: 0, got: 0, size: 0, error: "", groups: [], names: {} });
}

/** On sign-out: this device keeps nothing about the account's photos or the people in them. */
export async function wipePeople() {
  stopWorker();
  index.clear();
  loaded = false;
  failed.clear();
  await clear(faceStore).catch(() => {});
  await clear(nameStore).catch(() => {});
  usePeople.setState({ groups: [], names: {}, ...(usePeople.getState().on ? { phase: "off" as const } : {}) });
}

// ---- people, for the screens ----

/** Groups shown as people: anyone kept by the user, or seen in at least two photos. */
export function buildPeople(groups: Group[], names: Record<string, NameRec>, files: CloudFile[]): Person[] {
  const byKey = new Map<string, CloudFile>();
  for (const f of files) if (indexable(f)) byKey.set(thumbKey(f), f);
  const out: Person[] = [];
  for (const g of groups) {
    const faces: PersonFace[] = [];
    for (const id of g.faces) {
      const at = id.lastIndexOf("#");
      const key = id.slice(0, at);
      const file = byKey.get(key);
      const s = index.get(key)?.faces[Number(id.slice(at + 1))];
      if (file && s) faces.push({ id, file, b: s.b });
    }
    const seen = new Map<string, CloudFile>();
    for (const f of faces) seen.set(f.file.key, f.file);
    const n = names[g.pid];
    if (!faces.length || (!n && seen.size < 2)) continue;
    // cover: the biggest, clearest face
    const cover = faces.reduce((a, b) => (sizeOf(b) > sizeOf(a) ? b : a));
    const when = (f: CloudFile) => f.taken || f.date;
    out.push({ pid: g.pid, name: n?.name || "", hidden: !!n?.hidden, kept: !!n, faces, files: [...seen.values()].sort((a, b) => when(b) - when(a)), cover });
  }
  // named first, then by how often they appear
  return out.sort((a, b) => Number(!!b.name) - Number(!!a.name) || b.files.length - a.files.length);
}

function sizeOf(f: PersonFace) {
  const s = index.get(thumbKey(f.file))?.faces[Number(f.id.slice(f.id.lastIndexOf("#") + 1))];
  return (s?.size || 0) * (s?.score || 0);
}

/** People seen in one photo (for the photo's details). */
export function peopleIn(file: CloudFile, people: Person[]): Person[] {
  return people.filter((p) => !p.hidden && p.faces.some((f) => f.file.key === file.key));
}

async function saveName(pid: string, rec: NameRec | null) {
  const names = { ...usePeople.getState().names };
  if (rec) names[pid] = rec;
  else delete names[pid];
  usePeople.setState({ names });
  if (rec) await set(pid, rec, nameStore).catch(() => {});
  else await del(pid, nameStore).catch(() => {});
}

/** The user's record for a person, made from the faces currently in their group if there isn't one yet. */
function keep(p: Person): NameRec {
  const n = usePeople.getState().names[p.pid];
  return n ? { ...n, yes: [...new Set([...n.yes, ...p.faces.map((f) => f.id)])] } : { name: "", hidden: false, yes: p.faces.map((f) => f.id), no: [] };
}

/** Name someone. Giving two people the same name joins them. */
export async function renamePerson(p: Person, name: string, all: Person[]) {
  const clean = name.trim().replace(/\s+/g, " ").slice(0, 60);
  const same = clean && all.find((o) => o.pid !== p.pid && o.name.toLowerCase() === clean.toLowerCase());
  if (same) return mergePeople(p, same);
  await saveName(p.pid, { ...keep(p), name: clean });
  scheduleGroup(0);
}

export async function hidePerson(p: Person, hidden: boolean) {
  await saveName(p.pid, { ...keep(p), hidden });
  scheduleGroup(0);
}

/** `from` is the same person as `into`. */
export async function mergePeople(from: Person, into: Person) {
  const a = keep(from), b = keep(into);
  await saveName(into.pid, { name: b.name || a.name, hidden: b.hidden, yes: [...new Set([...b.yes, ...a.yes])], no: b.no.filter((id) => !a.yes.includes(id)) });
  if (from.pid !== into.pid) await saveName(from.pid, null);
  scheduleGroup(0);
}

/** These faces aren't this person. */
export async function notThisPerson(p: Person, faceIds: string[]) {
  const r = keep(p);
  const drop = new Set(faceIds);
  await saveName(p.pid, { ...r, yes: r.yes.filter((id) => !drop.has(id)), no: [...new Set([...r.no, ...faceIds])] });
  scheduleGroup(0);
}

/** Forget a name and corrections (the group goes back to being found automatically). */
export async function forgetPerson(p: Person) {
  await saveName(p.pid, null);
  scheduleGroup(0);
}

/** At startup, and again whenever someone signs in. */
export function initPeople() {
  if (!peopleAvailable()) return;
  onLogout(wipePeople);
  void startPeople();
  useLibrary.subscribe((s, p) => {
    if (s.account && s.account.id !== p.account?.id) void startPeople();
  });
}

// "Report a problem": the names given to people never go in a report.
addNameSource(() => Object.values(usePeople.getState().names).map((n) => n.name));
