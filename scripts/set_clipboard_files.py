import ctypes
import ctypes.wintypes as wt
import os
import struct
import sys
import time

CF_HDROP = 15
GMEM_MOVEABLE = 0x0002
GMEM_ZEROINIT = 0x0040
GHND = GMEM_MOVEABLE | GMEM_ZEROINIT
DROPEFFECT_COPY = 1

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32

kernel32.GlobalAlloc.argtypes = [wt.UINT, ctypes.c_size_t]
kernel32.GlobalAlloc.restype = wt.HGLOBAL
kernel32.GlobalLock.argtypes = [wt.HGLOBAL]
kernel32.GlobalLock.restype = ctypes.c_void_p
kernel32.GlobalUnlock.argtypes = [wt.HGLOBAL]
kernel32.GlobalUnlock.restype = wt.BOOL
kernel32.GlobalFree.argtypes = [wt.HGLOBAL]
kernel32.GlobalFree.restype = wt.HGLOBAL

user32.OpenClipboard.argtypes = [wt.HWND]
user32.OpenClipboard.restype = wt.BOOL
user32.EmptyClipboard.argtypes = []
user32.EmptyClipboard.restype = wt.BOOL
user32.SetClipboardData.argtypes = [wt.UINT, wt.HANDLE]
user32.SetClipboardData.restype = wt.HANDLE
user32.CloseClipboard.argtypes = []
user32.CloseClipboard.restype = wt.BOOL
user32.RegisterClipboardFormatW.argtypes = [wt.LPCWSTR]
user32.RegisterClipboardFormatW.restype = wt.UINT


def alloc_global_bytes(data: bytes):
    hglobal = kernel32.GlobalAlloc(GHND, len(data))
    if not hglobal:
        raise OSError("GlobalAlloc failed")
    ptr = kernel32.GlobalLock(hglobal)
    if not ptr:
        kernel32.GlobalFree(hglobal)
        raise OSError("GlobalLock failed")
    try:
        ctypes.memmove(ptr, data, len(data))
    finally:
        kernel32.GlobalUnlock(hglobal)
    return hglobal


def set_clipboard_files(paths):
    abs_paths = []
    for p in paths:
        ap = os.path.abspath(p)
        if not os.path.exists(ap):
            raise FileNotFoundError(f"File not found: {ap}")
        abs_paths.append(ap)

    # DROPFILES struct: DWORD pFiles; POINT pt (x,y); BOOL fNC; BOOL fWide;
    header = struct.pack("<IiiII", 20, 0, 0, 0, 1)
    files_blob = ("\0".join(abs_paths) + "\0\0").encode("utf-16-le")
    drop_data = header + files_blob
    effect_data = struct.pack("<I", DROPEFFECT_COPY)

    cf_drop_effect = user32.RegisterClipboardFormatW("Preferred DropEffect")

    opened = False
    for _ in range(15):
        if user32.OpenClipboard(None):
            opened = True
            break
        time.sleep(0.04)

    if not opened:
        raise OSError("Unable to open Windows clipboard")

    try:
        if not user32.EmptyClipboard():
            raise OSError("EmptyClipboard failed")

        h_drop = alloc_global_bytes(drop_data)
        if not user32.SetClipboardData(CF_HDROP, h_drop):
            kernel32.GlobalFree(h_drop)
            raise OSError("SetClipboardData(CF_HDROP) failed")

        if cf_drop_effect:
            h_eff = alloc_global_bytes(effect_data)
            if not user32.SetClipboardData(cf_drop_effect, h_eff):
                kernel32.GlobalFree(h_eff)
    finally:
        user32.CloseClipboard()


def main():
    if len(sys.argv) < 2:
        print("Usage: set_clipboard_files.py <path1> [path2 ...]", file=sys.stderr)
        sys.exit(1)
    set_clipboard_files(sys.argv[1:])
    print("OK")


if __name__ == "__main__":
    main()
