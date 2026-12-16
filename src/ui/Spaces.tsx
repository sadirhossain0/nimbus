// Shared spaces: folders you keep together with other people (each space is a Telegram group).
import { plainText } from "../core/plainError";
import {
  AddRounded, ArrowBackRounded, CreateNewFolderRounded, GroupAddRounded, GroupsRounded,
  MoreVertRounded, PeopleAltRounded, RefreshRounded, UploadFileRounded, WorkspacesRounded,
} from "@mui/icons-material";
import {
  Alert, Avatar, Box, Breadcrumbs, Button, Chip, CircularProgress, IconButton, Link, List, ListItemAvatar, ListItemButton, ListItemText,
  Menu, MenuItem, TextField, Tooltip, Typography,
} from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLibrary } from "../core/library";
import { baseName, joinPath, normPath, parentPath } from "../core/meta";
import {
  createSpace, deleteInSpace, deleteSpace, inviteLink, joinSpace, leaveSpace, loadPeople, loadSpaces, moveInSpace, newFolder, refreshSpace,
  renameInSpace, saveToNimbus, setOpen, uploadToSpace, useSpaces, type SpaceFile,
} from "../core/spaces";
import { downloadFile } from "../core/stream";
import type { SpaceInfo } from "../core/types";
import { Empty, FileRow, FolderRow, fileSecondary, fmtDate } from "./common";
import { choose, confirm, go, notify, pickFolder, prompt, setUI, useUI } from "./store";
import { openFile } from "./viewers/open";

/** Copy a link; where the clipboard can't be used, show the link so it can be copied by hand. */
function copyLink(l: string, done = "Link copied") {
  if (!navigator.clipboard) return notify(l);
  navigator.clipboard.writeText(l).then(() => notify(done), () => notify(l));
}

const errText = (e: any) => plainText(e);
async function attempt(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    notify(errText(e));
  }
}

/** The Shared spaces page: the list of spaces, or one space's folders. */
export function Spaces() {
  const desk = useUI((s) => s.desk);
  const list = useSpaces((s) => s.list);
  const error = useSpaces((s) => s.error);
  const target = useUI((s) => s.spaceTarget);
  const [open, setOpenId] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const close = () => setUI({ page: null });
  useEffect(() => {
    loadSpaces();
  }, []);
  useEffect(() => {
    if (!target) return;
    setOpenId(target);
    setUI({ spaceTarget: null });
  }, [target]);
  const current = open ? list?.find((s) => s.id === open) : undefined;

  return (
    <Box sx={{ position: desk ? "absolute" : "fixed", inset: 0, zIndex: desk ? 30 : 1200, bgcolor: "background.default", display: "flex", flexDirection: "column" }} data-testid="spaces">
      {current ? (
        <SpaceScreen space={current} onBack={() => setOpenId(null)} />
      ) : (
        <>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1, pt: "max(8px, env(safe-area-inset-top))", pb: 1 }}>
            <IconButton onClick={close} aria-label="Back"><ArrowBackRounded /></IconButton>
            <Typography variant="h6" fontWeight={800} sx={{ flex: 1 }}>Shared spaces</Typography>
            <Tooltip title="Refresh"><IconButton onClick={() => loadSpaces()} aria-label="Refresh"><RefreshRounded /></IconButton></Tooltip>
          </Box>
          <Box sx={{ flex: 1, overflowY: "auto", px: 2, pb: 4, maxWidth: 760, width: "100%", mx: "auto" }}>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              Folders you keep together with other people: everyone in a space can add files, and sees what the others added. Each
              space is a Telegram group, so the people in it can see each other's Telegram names.
            </Typography>
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 2 }}>
              <Button variant="contained" startIcon={<AddRounded />} data-testid="space-new" onClick={() => attempt(async () => {
                const name = await prompt("New shared space", "Name", "", { ok: "Create", message: "Friends you invite see this name." });
                if (!name?.trim()) return;
                const s = await createSpace(name.trim());
                setOpenId(s.id);
                notify(`“${s.title}” is ready. Invite people with its link.`);
              })}>New space</Button>
            </Box>
            <Box component="form" sx={{ display: "flex", gap: 1, mb: 3 }} onSubmit={(e) => {
              e.preventDefault();
              attempt(async () => {
                const s = await joinSpace(link);
                setLink("");
                setOpenId(s.id);
                notify(`You joined “${s.title}”`);
              });
            }}>
              <TextField size="small" fullWidth value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste an invite link to join a space"
                inputProps={{ "aria-label": "Invite link", "data-testid": "space-join-link" }} />
              <Button type="submit" variant="outlined" disabled={!link.trim()} data-testid="space-join">Join</Button>
            </Box>
            {error && <Alert severity="warning" sx={{ mb: 2 }}>{error}</Alert>}
            {!list && <Box sx={{ display: "grid", placeItems: "center", py: 6 }}><CircularProgress size={28} /></Box>}
            {list && !list.length && (
              <Empty icon={<WorkspacesRounded />} title="No shared spaces yet" text="Make one and send its link, or paste a link someone sent you." />
            )}
            {list && list.length > 0 && (
              <List disablePadding>
                {list.map((s) => (
                  <ListItemButton key={s.id} onClick={() => setOpenId(s.id)} sx={{ borderRadius: 3 }} data-testid="space-row">
                    <ListItemAvatar><Avatar sx={{ bgcolor: "primary.main" }}><GroupsRounded /></Avatar></ListItemAvatar>
                    <ListItemText primary={s.title} secondary={s.mine ? (s.open ? "Yours · everyone can add" : "Yours · only you can add") : s.open ? "Shared with you" : "Shared with you · view only"}
                      primaryTypographyProps={{ fontWeight: 700, noWrap: true }} />
                  </ListItemButton>
                ))}
              </List>
            )}
          </Box>
        </>
      )}
    </Box>
  );
}

function SpaceScreen({ space, onBack }: { space: SpaceInfo; onBack: () => void }) {
  const view = useSpaces((s) => s.views[space.id]);
  const account = useLibrary((s) => s.account);
  const [folder, setFolder] = useState("/");
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [people, setPeople] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    refreshSpace(space.id);
    const t = setInterval(() => document.visibilityState === "visible" && refreshSpace(space.id), 30_000);
    return () => clearInterval(t);
  }, [space.id]);
  useEffect(() => {
    if (people) loadPeople(space.id);
  }, [people, space.id]);
  const canAdd = space.open || space.mine;

  const here = useMemo(() => {
    const files = (view?.files || []).filter((f) => f.folder === folder).sort((a, b) => a.name.localeCompare(b.name));
    const sub = (view?.folders || []).filter((p) => p !== "/" && parentPath(p) === folder).sort();
    const count = (p: string) => (view?.files || []).filter((f) => f.folder === p || f.folder.startsWith(p + "/")).length + (view?.folders || []).filter((q) => parentPath(q) === p).length;
    return { files, sub, count };
  }, [view, folder]);

  const fileMenu = async (f: SpaceFile) => {
    const opts = [
      { label: "Open", value: "open", primary: true },
      { label: "Download", value: "download" },
      { label: "Save to my Nimbus…", value: "save" },
      ...(f.mine ? [{ label: "Rename…", value: "rename" }, { label: "Move to…", value: "move" }] : []),
      ...(f.mine || space.mine ? [{ label: "Delete", value: "delete" }] : []),
    ];
    const pick = await choose(f.name, `Added by ${f.mine ? "you" : f.byName} · ${fmtDate(f.date)}`, opts);
    if (pick === "open") openFile(f, here.files);
    if (pick === "download") await downloadFile(f);
    if (pick === "save") {
      const to = await pickFolder("Save to your Nimbus", "Save here");
      if (to === null) return;
      await attempt(async () => {
        const n = await saveToNimbus([f], to);
        notify(n ? `Saved to ${to === "/" ? "Home" : to}` : "Couldn't save it. Try again.");
      });
    }
    if (pick === "rename") {
      const name = await prompt("Rename", "Name", f.name, { ok: "Rename" });
      if (name?.trim() && name.trim() !== f.name) await attempt(() => renameInSpace(space.id, f, name));
    }
    if (pick === "move") {
      const opts2 = (view?.folders || []).filter((p) => p !== f.folder).sort().map((p) => ({ label: p === "/" ? `${space.title} (top)` : p.slice(1), value: p }));
      if (!opts2.length) return notify("Make another folder first.");
      const to = await choose("Move to", "Folders in this space", opts2);
      if (to !== null) await attempt(() => moveInSpace(space.id, [f], to));
    }
    if (pick === "delete") {
      const whose = f.mine ? "" : ` ${f.byName} added it; as the space's owner you can remove it.`;
      if (await confirm(`Delete “${f.name}”?`, `It's removed from the space for everyone.${whose}`, "Delete", true)) await attempt(() => deleteInSpace(space.id, [f]));
    }
  };

  const crumbs = folder === "/" ? [] : folder.slice(1).split("/");
  return (
    <>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1, pt: "max(8px, env(safe-area-inset-top))", pb: 0.5 }}>
        <IconButton onClick={() => (folder === "/" ? onBack() : setFolder(parentPath(folder)))} aria-label="Back"><ArrowBackRounded /></IconButton>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h6" fontWeight={800} noWrap data-testid="space-title">{space.title}</Typography>
          <Typography variant="caption" color="text.secondary" noWrap component="div">
            {space.mine ? "You own this space" : "Shared with you"} · {space.open ? "everyone can add files" : space.mine ? "only you can add files" : "view only"}
          </Typography>
        </Box>
        {space.mine && (
          <Tooltip title="Invite people"><IconButton aria-label="Invite people" data-testid="space-invite" onClick={() => attempt(async () => {
            const l = await inviteLink(space.id);
            const pick = await choose("Invite people", `Anyone with this link can join “${space.title}”, see its files and (unless you choose otherwise) add their own. They open it in Telegram or paste it in Nimbus → Shared spaces.\n\n${l}`, [
              { label: "Copy link", value: "copy", primary: true },
              ...(navigator.share ? [{ label: "Share…", value: "share" }] : []),
              { label: "New link (stops nobody)", value: "new" },
            ]);
            if (pick === "copy") copyLink(l);
            if (pick === "share") await navigator.share({ title: space.title, text: `Join “${space.title}” in Nimbus`, url: l }).catch(() => {});
            if (pick === "new") copyLink(await inviteLink(space.id, true), "New link copied");
          })}><GroupAddRounded /></IconButton></Tooltip>
        )}
        <Tooltip title="People"><IconButton aria-label="People" data-testid="space-people" onClick={() => setPeople((p) => !p)}><PeopleAltRounded /></IconButton></Tooltip>
        <IconButton aria-label="Space options" data-testid="space-menu" onClick={(e) => setMenu(e.currentTarget)}><MoreVertRounded /></IconButton>
        <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
          <MenuItem onClick={() => { setMenu(null); refreshSpace(space.id); }}>Refresh</MenuItem>
          {space.mine && (
            <MenuItem data-testid="space-open-toggle" onClick={() => { setMenu(null); attempt(() => setOpen(space.id, !space.open)); }}>
              {space.open ? "Only I can add files" : "Everyone can add files"}
            </MenuItem>
          )}
          {space.mine ? (
            <MenuItem data-testid="space-delete" sx={{ color: "error.main" }} onClick={async () => {
              setMenu(null);
              if (await confirm(`Delete “${space.title}”?`, "The space and all its files are deleted for everyone in it. Files people saved to their own Nimbus stay there.", "Delete space", true)) {
                await attempt(async () => {
                  await deleteSpace(space.id);
                  onBack();
                });
              }
            }}>Delete space</MenuItem>
          ) : (
            <MenuItem data-testid="space-leave" onClick={async () => {
              setMenu(null);
              if (await confirm(`Leave “${space.title}”?`, "You won't see its files any more. You can join again with an invite link.", "Leave")) {
                await attempt(async () => {
                  await leaveSpace(space.id);
                  onBack();
                });
              }
            }}>Leave space</MenuItem>
          )}
        </Menu>
      </Box>

      {people && (
        <Box sx={{ px: 2, pb: 1 }} data-testid="space-people-list">
          <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap" }}>
            {!view?.people && <CircularProgress size={18} />}
            {view?.people?.map((p) => (
              <Chip key={p.id} size="small" label={`${p.id === account?.id ? "You" : p.name}${p.owner ? " · owner" : ""}`} />
            ))}
          </Box>
        </Box>
      )}

      {crumbs.length > 0 && (
        <Breadcrumbs sx={{ px: 2.5, pb: 0.5 }} maxItems={4}>
          <Link component="button" underline="hover" color="inherit" onClick={() => setFolder("/")}>{space.title}</Link>
          {crumbs.map((c, i) => {
            const p = "/" + crumbs.slice(0, i + 1).join("/");
            return i === crumbs.length - 1 ? <Typography key={p} color="text.primary" fontWeight={700}>{c}</Typography>
              : <Link key={p} component="button" underline="hover" color="inherit" onClick={() => setFolder(p)}>{c}</Link>;
          })}
        </Breadcrumbs>
      )}

      <Box sx={{ flex: 1, overflowY: "auto", px: 1, pb: 12, maxWidth: 900, width: "100%", mx: "auto" }}>
        {view?.error && <Alert severity="warning" sx={{ m: 1 }}>{view.error}</Alert>}
        {!view?.files.length && view?.loading && <Box sx={{ display: "grid", placeItems: "center", py: 6 }}><CircularProgress size={28} /></Box>}
        {view && !view.loading && !here.files.length && !here.sub.length && !view.error && (
          <Empty icon={<WorkspacesRounded />} title={folder === "/" ? "Nothing here yet" : "Empty folder"} text={canAdd ? "Add files, or copy some from your Nimbus (select them in Files → Add to a space)." : "Files the owner adds show up here."} />
        )}
        <List disablePadding>
          {here.sub.map((p) => <FolderRow key={p} path={p} count={here.count(p)} onOpen={() => setFolder(p)} />)}
          {here.files.map((f) => (
            <FileRow key={f.key} file={f} onOpen={() => openFile(f, here.files)} onMore={() => fileMenu(f)}
              secondary={`${f.mine ? "You" : f.byName} · ${fileSecondary(f)}`} />
          ))}
        </List>
      </Box>

      {canAdd && (
        <Box sx={{ position: "absolute", right: 16, bottom: "max(16px, env(safe-area-inset-bottom))", display: "flex", gap: 1 }}>
          <Button variant="outlined" sx={{ bgcolor: "background.paper" }} startIcon={<CreateNewFolderRounded />} data-testid="space-new-folder" onClick={async () => {
            const name = await prompt("New folder", "Name", "", { ok: "Create" });
            const n = name?.trim().replace(/[/\\]/g, "-");
            if (!n) return;
            const p = normPath(joinPath(folder, n));
            newFolder(space.id, p);
            setFolder(p);
          }}>Folder</Button>
          <Button variant="contained" startIcon={<UploadFileRounded />} data-testid="space-upload" onClick={() => input.current?.click()}>Add files</Button>
          <input ref={input} type="file" multiple hidden data-testid="space-file-input" onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = "";
            if (!files.length) return;
            attempt(async () => {
              uploadToSpace(space.id, files, folder);
              notify(`Uploading ${files.length} file${files.length === 1 ? "" : "s"} to “${baseName(folder) || space.title}”`, { label: "View", run: () => go("transfers") });
            });
          }} />
        </Box>
      )}
    </>
  );
}

