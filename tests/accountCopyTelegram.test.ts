// The copy on a second account against stand-in Telegram accounts (real request and message types).
import { createRequire } from "node:module";
(globalThis as any).require = createRequire(import.meta.url);
(globalThis as any).indexedDB = { open: () => ({}) };
const { Api } = await import("telegram");
const { default: bigInt } = await import("big-integer");
const { makeCopyChannel, TelegramBackend } = await import("../src/core/telegramBackend");
const { buildCaption } = await import("../src/core/meta");

let failed = 0;
const ok = (c: boolean, m: string) => { console.log(`${c ? "ok  " : "FAIL"} ${m}`); if (!c) failed++; };
const user = (id: number, firstName: string) => new Api.User({ id: bigInt(id), accessHash: bigInt(id * 11), firstName });
const channel = (hash: number, o: any = {}) => new Api.Channel({ id: bigInt(500), accessHash: bigInt(hash), title: "Nimbus copy · Mina", broadcast: true, photo: new Api.ChatPhotoEmpty(), date: 1, ...o });
const account = (me: any, answers: Record<string, (r: any) => any>) => {
  const log: any[] = [];
  return { log, getMe: async () => me, invoke: async (r: any) => { log.push(r); const f = answers[r.className]; if (!f) throw new Error(`unexpected ${r.className}`); return f(r); } } as any;
};
const second = (o: any = {}) => account(user(2, "Mina"), {
  "channels.CreateChannel": () => ({ chats: [channel(77, { creator: true })] }),
  "messages.ExportChatInvite": () => ({ link: "https://t.me/+AbCdEfGhIjKl" }),
  "channels.GetParticipants": () => ({ users: [user(2, "Mina"), user(1, "Mina")] }),
  "channels.EditAdmin": () => true, "messages.EditExportedChatInvite": () => true, "channels.DeleteChannel": () => true, ...o,
});
const first = (o: any = {}) => account(user(1, "Mina"), { "messages.ImportChatInvite": () => ({ chats: [channel(99)] }), ...o });

const a = first(), b = second();
const to = await makeCopyChannel(a, b);
ok(to.id === "500" && to.hash === "99" && to.title === "Nimbus copy · Mina", "the channel, as the main account sees it");
ok(a.log[0].hash === "AbCdEfGhIjKl" && b.log.find((r: any) => r.className === "messages.ExportChatInvite").usageLimit === 1, "joined by a link that works once");
const admin = b.log.find((r: any) => r.className === "channels.EditAdmin");
ok(admin.userId.userId.toString() === "1" && admin.adminRights.postMessages === true && !admin.adminRights.deleteMessages && !admin.adminRights.addAdmins, "the main account may post, and gets no other right");
ok(b.log.at(-1).className === "messages.EditExportedChatInvite" && b.log.at(-1).revoked === true, "then the link is switched off");
const same = await makeCopyChannel(first(), account(user(1, "Mina"), {})).catch((e: Error) => e.message);
ok(/account you're using/.test(String(same)), "the same account twice: refused before anything is made");
const c = second({ "channels.EditAdmin": () => { throw new Error("CHAT_ADMIN_REQUIRED"); } });
await makeCopyChannel(first(), c).catch(() => {});
ok(c.log.at(-1).className === "channels.DeleteChannel", "it failed halfway: the new channel is removed");

const item = (id: number, src = "main"): any => ({ src, id, date: 1, name: `f${id}`, size: 1, mime: "", hasThumb: false, meta: { v: 1, p: "/" } });
let edit: any;
const main: any = first({
  "messages.ForwardMessages": (r: any) => ({ updates: r.id.map((id: number, i: number) => (id === 13 ? null : new Api.UpdateMessageID({ id: 1000 + id, randomId: r.randomId[i] }))).filter(Boolean) }),
});
main.editMessage = async (_: any, o: any) => { if (o.message === 1) throw Object.assign(new Error("400"), { errorMessage: "MESSAGE_ID_INVALID" }); if (o.message === 2) throw Object.assign(new Error("400"), { errorMessage: "MESSAGE_NOT_MODIFIED" }); edit = o; };
const doc = (id: number, caption: string) => new Api.Message({ id, date: 1, message: caption, peerId: new Api.PeerChannel({ channelId: bigInt(500) }), media: new Api.MessageMediaDocument({ document: new Api.Document({ id: bigInt(id * 7), accessHash: bigInt(1), fileReference: Buffer.from([1]), date: 1, mimeType: "a/b", size: bigInt(5), dcId: 1, attributes: [] }) }) });
main.getMessages = async (_: any, o: any) => (o.ids ? o.ids.map((id: number) => doc(id, "")) : [doc(44, "")]);
main.iterMessages = async function* () {
  yield doc(4, buildCaption("x", { v: 1, p: "/A" }));
  yield new Api.Message({ id: 3, date: 1, message: buildCaption("", { v: 1, k: "folder", p: "/Empty" }), peerId: new Api.PeerChannel({ channelId: bigInt(500) }) });
  yield new Api.Message({ id: 2, date: 1, message: "hello", peerId: new Api.PeerChannel({ channelId: bigInt(500) }) });
};
main.iterDialogs = async function* () {
  yield { entity: channel(1, { adminRights: new Api.ChatAdminRights({ postMessages: true }) }) };
  yield { entity: channel(2, { creator: true }) };
  yield { entity: channel(3) };
  yield { entity: channel(4, { creator: true, title: "Something else" }) };
};
const t = new TelegramBackend(main, "channel", { id: "9", hash: "8", title: "Nimbus Cloud" });
const many = Array.from({ length: 150 }, (_, i) => item(i + 1));
const ids = await t.copyInto(to, [...many, item(7, "saved")]);
const fw = main.log.filter((r: any) => r.className === "messages.ForwardMessages");
ok(ids[0] === 1001 && ids[12] === null && ids[149] === 1150 && ids[150] === 1007, "forwarded: each file's place in the copy, and the one that's gone");
ok(fw.length === 3 && fw[0].id.length === 100 && fw.every((r: any) => r.dropAuthor && !r.dropMediaCaptions && r.toPeer.accessHash.toString() === "99") && fw[2].fromPeer instanceof Api.InputPeerSelf, "100 at a time, with their details, from the channel and from Saved Messages");
ok((await t.copyDetails(to, 1, { v: 1, p: "/" }, "x")) === false && (await t.copyDetails(to, 2, { v: 1, p: "/" }, "x")) && (await t.copyDetails(to, 5, { v: 1, p: "/B" }, "x")) && /"p":"\/B"/.test(edit.text), "details: gone, the same already, written");
const list = await t.copyList(to);
ok(list.length === 2 && list[0].doc === "d28" && list[0].item.meta?.p === "/A" && !!list[1].item.folderMarker, "what's there: files and folders, not other messages");
ok((await t.fileIds([item(4), { ...item(3), folderMarker: true }])).join() === "d28,", "the same file has the same number in both");
const ch = await t.copyChannels();
ok(ch.own.length === 1 && ch.own[0].hash === "2" && ch.posting.length === 1 && ch.posting[0].hash === "1", "copies held here, and copies this account can add to");
process.exit(failed ? 1 : 0);
