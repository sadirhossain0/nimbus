import http.server, os, subprocess, sys, time, threading
F = os.path.abspath("ffmpeg.exe") if os.name == "nt" else "ffmpeg"
SRC = ["-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=60", "-f", "lavfi", "-i", "sine=440:d=60", "-c:v", "libx264", "-preset", "veryfast", "-g", "50", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"]
os.makedirs("w", exist_ok=True)
run = lambda *a: subprocess.run([F, "-hide_banner", "-loglevel", "error", "-y", *a], check=True)
run(*SRC, "w/all.mp4"); run("-i", "w/all.mp4", "-c", "copy", "w/all.mkv"); run("-i", "w/all.mp4", "-c", "copy", "w/all.ts")
run("-i", "w/all.mp4", "-c:v", "copy", "-c:a", "ac3", "w/ac3.mkv")
run("-i", "w/all.mp4", "-c:v", "mpeg4", "-c:a", "mp3", "w/divx.avi")
run("-i", "w/all.mp4", "-c:v", "libx265", "-c:a", "eac3", "w/hevc.mkv")
run("-i", "w/all.mp4", "-c:v", "libx264", "-pix_fmt", "yuv420p10le", "-c:a", "aac", "w/ten.mkv")
run("-i", "w/all.mp4", "-c:v", "libvpx", "-deadline", "realtime", "-c:a", "libopus", "w/web.webm")
run("-i", "w/all.mp4", "-c", "copy", "-f", "hls", "-hls_time", "4", "-hls_playlist_type", "vod", "w/vod.m3u8")
run("-i", "w/all.mp4", "-c", "copy", "-f", "hls", "-hls_time", "4", "-hls_playlist_type", "event", "-hls_flags", "omit_endlist", "w/event.m3u8")
LIVE = {
    "/live.mp4": ("video/mp4", ["-c", "copy", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov+default_base_moof"]),
    "/live.ts": ("video/mp2t", ["-c", "copy", "-f", "mpegts"]),
    "/live.mkv": ("video/x-matroska", ["-c", "copy", "-f", "matroska", "-live", "1"]),
    "/live.wmv": ("video/x-ms-wmv", ["-c:v", "wmv2", "-b:v", "4M", "-c:a", "wmav2", "-f", "asf"]),
}
TYPES = {"mp4": "video/mp4", "mkv": "video/x-matroska", "ts": "video/mp2t", "avi": "video/x-msvideo", "webm": "video/webm", "m3u8": "application/vnd.apple.mpegurl"}
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, f, *a): print("   ", self.path, self.headers.get("Range"), self.headers.get("User-Agent"), flush=True)
    def do_HEAD(self): self.do_GET(True)
    def do_GET(self, head=False):
        try:
            # "sized": the same live stream, said to be huge and seekable, which it isn't.
            p = self.path
            if p in LIVE:
                kind, how = LIVE[p]
                self.send_response(200); self.send_header("Content-Type", kind); self.send_header("Connection", "close"); self.end_headers()
                if head: return
                q = subprocess.Popen([F, "-hide_banner", "-loglevel", "error", "-re", "-i", "w/all.mp4", *how, "pipe:1"], stdout=subprocess.PIPE)
                while b := q.stdout.read1(65536): self.wfile.write(b)
                self.close_connection = True; return
            d = open("w" + p, "rb").read(); r = self.headers.get("Range"); a, z = 0, len(d)
            if r: x, y = r[6:].split("-"); a = int(x or 0); z = int(y) + 1 if y else z; z = min(z, len(d))
            self.send_response(206 if r else 200); self.send_header("Content-Type", TYPES[p.split(".")[-1]]); self.send_header("Accept-Ranges", "bytes"); self.send_header("Content-Length", str(z - a))
            if r: self.send_header("Content-Range", f"bytes {a}-{z-1}/{len(d)}")
            self.end_headers()
            if not head: self.wfile.write(d[a:z])
        except (ConnectionError, OSError) as e: self.close_connection = True
open("w/ready", "w").close()
http.server.ThreadingHTTPServer(("127.0.0.1", 8765), H).serve_forever()
