"""Windows launch window and loopback host for План PS."""

import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import webbrowser

TITLE = "План PS"
ROOT = Path(__file__).resolve().parent
PORTS = range(4180, 4185)
READY_PATH = "/__plan_ps_ready"
READY_BODY = b"PlanPS-editor-v2"
ASSET_PATH = re.compile(r"/(?:index\.html|favicon\.ico|src/(?:[a-z]+/)*[a-z]+\.(?:js|css))?")
ASSET_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".ico": "image/x-icon",
}


class EditorRequest(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(8)
        super().setup()

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_asset()

    def do_HEAD(self):
        self.send_asset()

    def send_asset(self):
        if self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}":
            self.send_error(400)
            return
        if self.path == READY_PATH:
            body, mime = READY_BODY, "text/plain"
        elif ASSET_PATH.fullmatch(self.path):
            asset = ROOT / "editor" / (self.path[1:] or "index.html")
            try:
                body, mime = asset.read_bytes(), ASSET_TYPES[asset.suffix]
            except OSError:
                self.send_error(404)
                return
        else:
            self.send_error(404)
            return

        self.server.last_request = time.monotonic()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command == "GET":
            try:
                self.wfile.write(body)
            except OSError:
                pass


def serve(port):
    try:
        with ThreadingHTTPServer(("127.0.0.1", port), EditorRequest) as server:
            server.timeout = 30
            server.last_request = time.monotonic()
            while time.monotonic() - server.last_request < 8 * 3600:
                server.handle_request()
    except OSError:
        # Another service can already be using this port.
        return


def server_ready(port):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=0.35)
    try:
        connection.request("GET", READY_PATH)
        response = connection.getresponse()
        return response.status == 200 and response.read(len(READY_BODY) + 1) == READY_BODY
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def editor_url():
    for port in PORTS:
        url = f"http://127.0.0.1:{port}/"
        if server_ready(port):
            return url
        process = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), "--serve", str(port)],
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        for _ in range(18):
            if server_ready(port):
                return url
            if process.poll() is not None:
                break
            time.sleep(0.12)
        if process.poll() is None:
            process.terminate()
            process.wait()
    raise RuntimeError("Не удалось запустить редактор на локальном адресе.")


def edge_path():
    for variable in ("ProgramFiles(x86)", "ProgramFiles"):
        directory = os.environ.get(variable)
        if directory:
            candidate = Path(directory) / "Microsoft/Edge/Application/msedge.exe"
            if candidate.is_file():
                return candidate
    raise RuntimeError("Для отдельного окна нужен Microsoft Edge или разрешённая сборка План PS.")


def open_editor(mode, screen):
    if mode == "browser":
        # ShellExecute opens the Windows default browser and reports association errors.
        os.startfile(editor_url())
        return

    try:
        subprocess.Popen([str(ROOT / "PlanPS.exe")], cwd=ROOT)
        return
    except OSError as error:
        if error.winerror not in (5, 577, 1260, 4551):
            raise

    edge = edge_path()
    profile = Path(os.environ["LOCALAPPDATA"]) / "PlanPS" / "EdgeApp"
    width, height = min(1280, screen[0]), min(840, screen[1])
    x, y = (screen[0] - width) // 2, (screen[1] - height) // 2
    subprocess.Popen([
        str(edge), f"--app={editor_url()}", f"--user-data-dir={profile}",
        "--no-first-run", "--no-default-browser-check",
        f"--window-position={x},{y}", f"--window-size={width},{height}",
    ])


def choose_mode():
    import tkinter as tk
    from tkinter import messagebox

    window = tk.Tk()
    window.title(TITLE)
    window.resizable(False, False)
    window.iconbitmap(str(ROOT / "PlanPS.ico"))
    window.configure(background="#20242b")
    screen = window.winfo_screenwidth(), window.winfo_screenheight()
    width, height = 500, 310
    window.geometry(f"{width}x{height}+{(screen[0] - width) // 2}+{(screen[1] - height) // 2}")

    content = tk.Frame(window, background="#20242b", padx=26, pady=20)
    content.pack(fill="both", expand=True)

    def label(text, font, foreground, space):
        item = tk.Label(content, text=text, font=font, foreground=foreground,
                        background="#20242b", anchor="w", justify="left", wraplength=440)
        item.pack(fill="x", pady=space)
        return item

    def select(mode):
        for button in buttons:
            button.configure(state="disabled")
        hint.configure(text="Открываю редактор…")
        window.update_idletasks()
        try:
            open_editor(mode, screen)
        except (OSError, RuntimeError) as error:
            messagebox.showerror(TITLE, str(error), parent=window)
            hint.configure(text=note)
            for button in buttons:
                button.configure(state="normal")
            return
        window.destroy()

    def launch_button(text, mode, bg, fg, hover):
        button = tk.Button(
            content, text=text, command=lambda: select(mode), font=("Segoe UI", 11, "bold"),
            background=bg, foreground=fg, activebackground=hover, activeforeground=fg,
            relief="flat", borderwidth=0, highlightthickness=2, highlightbackground="#20242b",
            highlightcolor="#a1f4da", cursor="hand2", pady=8,
        )
        button.pack(fill="x", pady=(0, 6))
        return button

    label(TITLE, ("Segoe UI", 24, "bold"), "#eff4f8", (0, 6))
    label("Как открыть редактор?", ("Segoe UI", 11), "#c4cdd7", (0, 14))
    buttons = (
        launch_button("Открыть в отдельном приложении", "desktop", "#a1f4da", "#18362e", "#c4fae9"),
        launch_button("Открыть в браузере", "browser", "#333b47", "#eff4f8", "#465363"),
    )
    note = "Если Windows блокирует сборку, отдельное окно откроется через Microsoft Edge."
    hint = label(note, ("Segoe UI", 9), "#b0bbc7", (8, 0))
    window.bind("<Escape>", lambda event: window.destroy())
    for button in buttons:
        button.bind("<Return>", lambda event: event.widget.invoke())
    buttons[0].focus_set()
    window.mainloop()


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--serve" and int(sys.argv[2]) in PORTS:
        serve(int(sys.argv[2]))
    else:
        choose_mode()
