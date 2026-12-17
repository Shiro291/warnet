"""Native Windows calls used by the agent (ctypes only, no pywin32 needed).

Everything here is best-effort: a call that fails on an unusual machine (locked-down
permissions, an older Windows, a session without a desktop) logs and reports False
instead of taking the agent down.
"""
from __future__ import annotations

import ctypes
import logging
import os
import subprocess
import threading
import time
from contextlib import contextmanager
from ctypes import wintypes
from typing import Iterator

from .base import Capabilities, PlatformBase, PlatformError, friendly_app_name

log = logging.getLogger("warnet.agent.platform")

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
try:
    shell32 = ctypes.WinDLL("shell32", use_last_error=True)
except OSError:  # pragma: no cover
    shell32 = None

# --- constants ---------------------------------------------------------------
WH_KEYBOARD_LL, WH_MOUSE_LL = 13, 14
WM_QUIT = 0x0012
WM_MOUSEMOVE = 0x0200
WM_MOUSEWHEEL = 0x020A
WM_MOUSEHWHEEL = 0x020E
WM_XBUTTONDOWN, WM_XBUTTONUP = 0x020B, 0x020C
_BLOCKED_WM = frozenset(
    {0x0100, 0x0101, 0x0102, 0x0103, 0x0104, 0x0105, 0x0106, 0x0107}  # key/system-key down/up/dead char
    | {WM_MOUSEMOVE, 0x0201, 0x0202, 0x0203, 0x0204, 0x0205, 0x0206, 0x0207, 0x0208, 0x0209}
    | {WM_MOUSEWHEEL, WM_MOUSEHWHEEL, WM_XBUTTONDOWN, WM_XBUTTONUP}
)
SW_RESTORE = 9
HWND_TOPMOST = -1
SWP_NOSIZE, SWP_NOMOVE, SWP_SHOWWINDOW = 0x0001, 0x0002, 0x0040
GWL_EXSTYLE = -20
WS_EX_LAYERED, WS_EX_TRANSPARENT, WS_EX_TOOLWINDOW = 0x00080000, 0x00000020, 0x00000080
SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN = 76, 77, 78, 79
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
ERROR_ALREADY_EXISTS = 183
HookProc = ctypes.WINFUNCTYPE(wintypes.LRESULT, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)


def _define_prototypes() -> None:
    """Explicit argument types: handles are pointer sized, mistakes here crash the process."""
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.SetWindowsHookExW.argtypes = [ctypes.c_int, HookProc, wintypes.HINSTANCE, wintypes.DWORD]
    user32.SetWindowsHookExW.restype = wintypes.HANDLE
    user32.UnhookWindowsHookEx.argtypes = [wintypes.HANDLE]
    user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
    user32.PostThreadMessageW.argtypes = [wintypes.DWORD, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.BringWindowToTop.argtypes = [wintypes.HWND]
    user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    user32.GetParent.argtypes = [wintypes.HWND]
    user32.GetParent.restype = wintypes.HWND
    user32.GetSystemMetrics.argtypes = [ctypes.c_int]
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    kernel32.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    kernel32.ReleaseMutex.argtypes = [wintypes.HANDLE]
    if shell32 is not None:
        shell32.IsUserAnAdmin.restype = wintypes.BOOL


_define_prototypes()

# 64-bit Windows exports SetWindowLongPtrW, a 32-bit Python has to use SetWindowLongW
_GetWindowLong = getattr(user32, "GetWindowLongPtrW", None) or user32.GetWindowLongW
_SetWindowLong = getattr(user32, "SetWindowLongPtrW", None) or user32.SetWindowLongW
_GetWindowLong.restype = ctypes.c_ssize_t
_GetWindowLong.argtypes = [wintypes.HWND, ctypes.c_int]
_SetWindowLong.restype = ctypes.c_ssize_t
_SetWindowLong.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t]


class WindowsPlatform(PlatformBase):
    name = "windows"
    capabilities = Capabilities(
        input_block=True,
        foreground=True,
        task_manager_policy=True,
        click_through=True,
        shutdown=True,
        active_window=True,
        autostart=True,
    )

    def __init__(self) -> None:
        self._hook_lock = threading.Lock()
        self._hook_thread: threading.Thread | None = None
        self._hook_thread_id = 0
        self._hooks: tuple[wintypes.HANDLE, wintypes.HANDLE] | None = None
        self._hook_refs: tuple[HookProc, HookProc] | None = None  # keep the callbacks alive
        self._own_windows: set[int] = set()  # lock screen and overlay handles
        self._process_names: dict[int, tuple[str, float]] = {}
        self._task_manager_disabled = False

    # --- setup ----------------------------------------------------------------
    def prepare_gui(self) -> None:
        """Make the process DPI aware so the full-screen lock window and screenshots use real pixels."""
        try:
            shcore = ctypes.WinDLL("shcore", use_last_error=True)
            if shcore.SetProcessDpiAwareness(2) == 0:  # E_INVALIDARG when already set
                return
        except OSError:
            pass
        try:
            user32.SetProcessDPIAware()
        except (AttributeError, OSError):  # pragma: no cover
            pass

    def register_own_window(self, hwnd: int | None, owned: bool = True) -> None:
        """Remember our own windows so they are never reported as the customer's program."""
        if hwnd:
            if owned:
                self._own_windows.add(int(hwnd))
            else:
                self._own_windows.discard(int(hwnd))

    def is_admin(self) -> bool:
        try:
            return bool(shell32 is not None and shell32.IsUserAnAdmin())
        except Exception:  # pragma: no cover
            return False

    # --- running programs ----------------------------------------------------
    def active_window(self) -> tuple[str | None, str | None]:
        hwnd = user32.GetForegroundWindow()
        if not hwnd or int(hwnd) in self._own_windows:
            return None, None
        title = ""
        length = user32.GetWindowTextLengthW(hwnd)
        if length:
            buffer = ctypes.create_unicode_buffer(length + 1)
            if user32.GetWindowTextW(hwnd, buffer, length + 1):
                title = buffer.value.strip()
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        return (title or None), friendly_app_name(self._process_name(pid.value))

    def _process_name(self, pid: int) -> str | None:
        """File name of the process, cached per pid (ids are reused by Windows, hence the TTL)."""
        cached = self._process_names.get(pid)
        if cached and time.monotonic() - cached[1] < 30:
            return cached[0]
        name = None
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if handle:
            try:
                size = wintypes.DWORD(1024)
                buffer = ctypes.create_unicode_buffer(1024)
                if kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                    name = os.path.basename(buffer.value)
            finally:
                kernel32.CloseHandle(handle)
        self._process_names[pid] = (name, time.monotonic())
        if len(self._process_names) > 512:
            self._process_names.clear()
        return name

    # --- input blocking ------------------------------------------------------
    @staticmethod
    def _low_level_hook(n_code: int, w_param: int, _l_param: int) -> int:
        if n_code < 0:  # hook chain contract: pass anything we are told to ignore
            return 0
        return 1 if w_param in _BLOCKED_WM else 0  # 1 = swallow the event

    def _hook_main(self) -> None:
        """Thread body: installs the hooks and pumps messages so Windows keeps calling them."""
        try:
            keyboard_proc, mouse_proc = HookProc(self._low_level_hook), HookProc(self._low_level_hook)
            self._hook_refs = (keyboard_proc, mouse_proc)
            self._hook_thread_id = kernel32.GetCurrentThreadId()
            keyboard_hook = user32.SetWindowsHookExW(WH_KEYBOARD_LL, keyboard_proc, None, 0)
            mouse_hook = user32.SetWindowsHookExW(WH_MOUSE_LL, mouse_proc, None, 0)
        except Exception as exc:
            log.error("cannot install the input hooks: %s", exc)
            self._hook_ready.set()
            return
        if not keyboard_hook or not mouse_hook:
            log.error("SetWindowsHookExW failed (error %s)", ctypes.get_last_error())
            if keyboard_hook:
                user32.UnhookWindowsHookEx(keyboard_hook)
            if mouse_hook:
                user32.UnhookWindowsHookEx(mouse_hook)
            self._hook_ready.set()
            return
        self._hooks = (keyboard_hook, mouse_hook)
        self._hook_ready.set()
        log.info("keyboard and mouse are blocked")
        message = wintypes.MSG()
        while user32.GetMessageW(ctypes.byref(message), None, 0, 0) > 0:
            pass
        user32.UnhookWindowsHookEx(keyboard_hook)
        user32.UnhookWindowsHookEx(mouse_hook)
        self._hooks, self._hook_refs = None, None
        log.info("keyboard and mouse are unblocked")

    def block_input(self) -> bool:
        with self._hook_lock:
            if self._hooks is not None and self._hook_thread is not None and self._hook_thread.is_alive():
                return True
            self._hook_ready = threading.Event()
            self._hook_thread = threading.Thread(target=self._hook_main, name="warnet-input-hook", daemon=True)
            self._hook_thread.start()
            if not self._hook_ready.wait(5):
                log.error("the input hook thread did not start")
                return False
            return self._hooks is not None

    def unblock_input(self) -> None:
        with self._hook_lock:
            thread, thread_id, hooks = self._hook_thread, self._hook_thread_id, self._hooks
            if hooks and thread_id:
                user32.PostThreadMessageW(thread_id, WM_QUIT, 0, 0)
            if thread is not None and thread.is_alive():
                thread.join(3)
            if self._hooks is not None:
                log.error("the input hooks could not be removed; the PC stays locked until the agent restarts")
            self._hook_thread_id = 0

    # --- window helpers ------------------------------------------------------
    def window_handle(self, tk_window) -> int | None:
        """Tk puts every toplevel inside a wrapper window; the wrapper is the real window."""
        try:
            child = int(tk_window.winfo_id())
        except Exception:
            return None
        parent = user32.GetParent(child)
        return int(parent or child) or None

    def raise_foreground(self, hwnd: int) -> bool:
        if not hwnd:
            return False
        current = kernel32.GetCurrentThreadId()
        foreground = user32.GetForegroundWindow()
        foreground_thread = user32.GetWindowThreadProcessId(foreground, None) if foreground else 0
        attached = False
        if foreground_thread and foreground_thread != current:
            attached = bool(user32.AttachThreadInput(current, foreground_thread, True))
        try:
            user32.ShowWindow(hwnd, SW_RESTORE)
            user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW)
            user32.BringWindowToTop(hwnd)
            return bool(user32.SetForegroundWindow(hwnd))
        finally:
            if attached:
                user32.AttachThreadInput(current, foreground_thread, False)

    def is_foreground(self, hwnd: int) -> bool | None:
        if not hwnd:
            return None
        return bool(user32.GetForegroundWindow()) and int(user32.GetForegroundWindow()) == int(hwnd)

    def make_click_through(self, hwnd: int) -> bool:
        """Turn a top-level window into a transparent tool window that ignores the mouse."""
        if not hwnd:
            return False
        style = _GetWindowLong(hwnd, GWL_EXSTYLE)
        if not style:
            return False
        _SetWindowLong(hwnd, GWL_EXSTYLE, style | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW)
        return True

    def set_task_manager_enabled(self, enabled: bool) -> bool:
        """HKCU policy DisableTaskMgr: stops Task Manager (and its "new task" shortcut) while locked."""
        import winreg

        key_path = r"Software\Microsoft\Windows\CurrentVersion\Policies\System"
        try:
            with winreg.CreateKeyEx(
                winreg.HKEY_CURRENT_USER, key_path, 0, winreg.KEY_SET_VALUE | winreg.KEY_WOW64_64KEY
            ) as key:
                if enabled:
                    try:
                        winreg.DeleteValue(key, "DisableTaskMgr")
                    except FileNotFoundError:
                        pass
                else:
                    winreg.SetValueEx(key, "DisableTaskMgr", 0, winreg.REG_DWORD, 1)
        except OSError as exc:
            log.warning("cannot change the Task Manager policy: %s", exc)
            return False
        self._task_manager_disabled = not enabled
        return True

    def virtual_screen(self) -> tuple[int, int, int, int] | None:
        values = [user32.GetSystemMetrics(index) for index in (SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN)]
        if values[2] <= 0:
            return None
        return values[0], values[1], values[2], values[3]

    # --- power ----------------------------------------------------------------
    def shutdown(self, delay_seconds: int = 0, restart: bool = False, message: str = "") -> None:
        """``shutdown.exe`` with a delay and a comment shown by Windows. Fails loudly when refused."""
        delay = max(0, int(delay_seconds))
        command = ["shutdown.exe", "/r" if restart else "/s", "/t", str(delay)]
        if message:
            command += ["/c", message[:512]]
        try:
            result = subprocess.run(
                command,
                capture_output=True,
                text=True,
                timeout=20,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise PlatformError(f"cannot run shutdown.exe: {exc}") from exc
        if result.returncode != 0:
            # 1190 = a shutdown is already scheduled; nothing more to do
            if result.returncode == 1190:
                return
            detail = (result.stderr or result.stdout or "").strip()
            raise PlatformError(f"Windows refused the shutdown (code {result.returncode}): {detail}")

    def abort_shutdown(self) -> None:
        subprocess.run(["shutdown.exe", "/a"], capture_output=True, timeout=20)

    # --- one agent per PC ---------------------------------------------------
    @contextmanager
    def single_instance(self, name: str, data_dir=None) -> Iterator[bool]:
        mutex = kernel32.CreateMutexW(None, False, f"Local\\{name}")
        exists = ctypes.get_last_error() == ERROR_ALREADY_EXISTS
        try:
            yield bool(mutex) and not exists
        finally:
            if mutex:
                kernel32.ReleaseMutex(mutex)
                kernel32.CloseHandle(mutex)
