/** Where a file lives: the main storage (private channel or Saved Messages) or Quick Save. */
export type Src = "main" | "saved";
export type Category = "photo" | "video" | "audio" | "document" | "archive" | "other";

/** Metadata stored as JSON on the last line of each Telegram caption. */
export interface FileMeta {
  v: 1;
  /** "folder" for empty-folder markers. */
  k?: "folder";
  /** Folder path, e.g. "/Movies/2026". */
  p: string;
  /** Display name (original name of a split file, or a renamed file). */
  n?: string;
  /** Split files: group id, part index (0-based), part count, total size. */
  g?: string;
  i?: number;
  c?: number;
  t?: number;
  /** SHA-256 of the whole file (hex). */
  h?: string;
  /** Favorite. */
  f?: 1;
  /** In trash since (ms). */
  x?: number;
  /** Tags (lower case, without #). */
  tg?: string[];
  /** Note. */
  nt?: string;
  /** When a photo was taken (ms, from its EXIF data). */
  ct?: number;
}

/** One stored message (one file, one part of a split file, or a folder marker). */
export interface RawItem {
  src: Src;
  id: number;
  date: number;
  name: string;
  size: number;
  mime: string;
  meta: FileMeta | null;
  hasThumb: boolean;
  folderMarker?: boolean;
}

/** A logical file as the user sees it (split parts joined together). */
export interface CloudFile {
  key: string;
  src: Src;
  name: string;
  size: number;
  mime: string;
  category: Category;
  folder: string;
  date: number;
  hash?: string;
  fav: boolean;
  trashed?: number;
  tags: string[];
  note?: string;
  /** When a photo was taken, if known. */
  taken?: number;
  parts: RawItem[];
  /** Duplicate copies of parts (left by an interrupted upload); never read, but moved/deleted with the file. */
  extraParts?: RawItem[];
  /** Stored encrypted in the private vault. */
  vault?: boolean;
  partCount: number;
  /** Indexes of parts that are expected but missing in Telegram. */
  missing: number[];
}

export interface Account {
  id: string;
  name: string;
  username?: string;
  phone?: string;
}

export interface UploadSession {
  size: number;
  totalParts: number;
  /** Chunks already on the server (resume). */
  done: Set<number>;
  resumeKey?: string;
  data?: any;
}

export interface FinishOpts {
  src: Src;
  name: string;
  mime: string;
  meta: FileMeta;
  displayName: string;
  thumb?: Blob | null;
  video?: { duration: number; w: number; h: number } | null;
}

/** Thrown by finishUpload when Telegram reports a chunk it never received. */
export class MissingChunkError extends Error {
  constructor(public index: number) {
    super(`Chunk ${index} missing`);
  }
}

/** Everything the app needs from a storage backend. Telegram and Demo implement it. */
export interface Backend {
  kind: "telegram" | "demo";
  account(): Promise<Account>;
  destinationLabel(): string;
  /** Identifies where "main" files live (e.g. the channel id), so caches never mix storages. */
  storageId(): string;
  list(onProgress?: (count: number) => void): Promise<RawItem[]>;
  beginUpload(size: number, name: string, resumeKey?: string): Promise<UploadSession>;
  uploadChunk(s: UploadSession, index: number, bytes: Uint8Array): Promise<void>;
  finishUpload(s: UploadSession, opts: FinishOpts): Promise<RawItem>;
  /** Read `count` consecutive CHUNK-sized chunks starting at chunk `first`. */
  readChunks(item: RawItem, first: number, count: number): Promise<Uint8Array[]>;
  thumbnail(item: RawItem): Promise<Blob | null>;
  updateMeta(item: RawItem, meta: FileMeta, displayName: string): Promise<void>;
  copy(item: RawItem, meta: FileMeta, displayName: string): Promise<RawItem>;
  remove(items: RawItem[]): Promise<void>;
  addFolder(path: string): Promise<RawItem>;
  logout(): Promise<void>;
}
