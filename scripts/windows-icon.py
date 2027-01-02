"""Embed the existing 256px RGBA PNG in both Windows executables."""
import ctypes as ct
from ctypes import wintypes as win
from pathlib import Path
import struct
import sys


def embed(path, png):
    kernel = ct.WinDLL('kernel32', use_last_error=True)
    begin = kernel.BeginUpdateResourceW
    begin.argtypes = [win.LPCWSTR, win.BOOL]
    begin.restype = win.HANDLE
    update = kernel.UpdateResourceW
    update.argtypes = [win.HANDLE, ct.c_void_p, ct.c_void_p, win.WORD, ct.c_void_p, win.DWORD]
    end = kernel.EndUpdateResourceW
    end.argtypes = [win.HANDLE, win.BOOL]
    # GRPICONDIR followed by one GRPICONDIRENTRY. Zero dimensions encode 256.
    group = struct.pack('<HHHBBBBHHIH', 0, 1, 1, 0, 0, 0, 0, 1, 32, len(png), 1)
    handle = begin(path, False)
    if not handle:
        raise ct.WinError(ct.get_last_error())
    try:
        for kind, data in [(3, png), (14, group)]:
            if not update(handle, kind, 1, 0, data, len(data)):
                raise ct.WinError(ct.get_last_error())
    except BaseException:
        end(handle, True)
        raise
    if not end(handle, False):
        raise ct.WinError(ct.get_last_error())

    extract = ct.windll.shell32.ExtractIconExW
    extract.argtypes = [win.LPCWSTR, ct.c_int, ct.POINTER(win.HICON), ct.POINTER(win.HICON), win.UINT]
    large, small = win.HICON(), win.HICON()
    extract(path, 0, ct.byref(large), ct.byref(small), 1)
    if not large.value or not small.value:
        raise RuntimeError(f'Cannot extract large and small icons from {path}')
    for icon in [large, small]:
        ct.windll.user32.DestroyIcon(icon)


if __name__ == '__main__':
    png = Path('favicon.png').read_bytes()
    if png[:8] != b'\x89PNG\r\n\x1a\n' or struct.unpack_from('>IIBB', png, 16) != (256, 256, 8, 6):
        raise ValueError('Expected 256x256 RGBA favicon.png')
    for exe in sys.argv[1:]:
        embed(exe, png)
