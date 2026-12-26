#!/usr/bin/env python3
"""Parallel stand-ins for two slow commands the cleanup jobs run over millions of files.

disk-scan.py size PATH...          kilobytes per path, one line each: what `du -sk` prints
disk-scan.py artifacts DEPTH ROOT...
    node_modules, .venv and target folders at most DEPTH levels under each root, in the order `find`
    lists them. The first root is the home folder: its Library and dot-folders are skipped, except a
    dot-folder that is itself one of the other roots.

`du` and `find` read one folder at a time, so on an SSD they mostly wait for the previous answer. This
splits the tree between processes. On macOS getattrlistbulk(2) also returns the sizes together with the
names, which saves one lstat(2) per file; elsewhere the sizes come from lstat.
"""

import ctypes
import errno
import multiprocessing
import os
import stat
import struct
import sys
from concurrent.futures import ProcessPoolExecutor

# More than this wait on each other for the kernel's file table: 6 beat 4, 8 and 12 on a 12+4 core Mac.
WORKERS = min(6, os.cpu_count() or 1)
# Enough pieces that one huge folder does not leave the other workers idle.
PIECES = WORKERS * 32
ARTIFACTS = {b"node_modules", b".venv", b"target"}
OPEN_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


# --- Sizes: each reader returns (subfolder names, bytes, [(device, inode, bytes)] of hard-linked files).


def read_sizes_lstat(folder):
    names, size, linked = [], 0, []
    with os.scandir(folder) as entries:
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                names.append(os.fsencode(entry.name))
                continue
            try:
                info = entry.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            if info.st_nlink > 1:
                linked.append((info.st_dev, info.st_ino, info.st_blocks * 512))
            else:
                size += info.st_blocks * 512
    return names, size, linked


class AttrList(ctypes.Structure):
    _fields_ = [
        ("bitmapcount", ctypes.c_ushort),
        ("reserved", ctypes.c_ushort),
        ("commonattr", ctypes.c_uint32),
        ("volattr", ctypes.c_uint32),
        ("dirattr", ctypes.c_uint32),
        ("fileattr", ctypes.c_uint32),
        ("forkattr", ctypes.c_uint32),
    ]


# <sys/attr.h>
ATTR_BIT_MAP_COUNT = 5
ATTR_CMN_RETURNED_ATTRS = 0x80000000
ATTR_CMN_NAME = 0x1
ATTR_CMN_DEVID = 0x2
ATTR_CMN_OBJTYPE = 0x8
ATTR_CMN_FILEID = 0x2000000
ATTR_FILE_LINKCOUNT = 0x1
ATTR_FILE_ALLOCSIZE = 0x4
VDIR = 2
COMMON = ATTR_CMN_RETURNED_ATTRS | ATTR_CMN_NAME | ATTR_CMN_DEVID | ATTR_CMN_OBJTYPE | ATTR_CMN_FILEID
FILE = ATTR_FILE_LINKCOUNT | ATTR_FILE_ALLOCSIZE
WANTED = AttrList(ATTR_BIT_MAP_COUNT, 0, COMMON, 0, 0, FILE, 0)
# length, the five returned-attribute sets, name offset and length, device, type, inode
ENTRY = struct.Struct("=IIIIIIiIiIQ")
NAME_REFERENCE = 24  # the name offset counts from here
LINKS_AND_BYTES = struct.Struct("=IQ")  # follows ENTRY for anything but a folder
BUFFER = ctypes.create_string_buffer(256 * 1024)


def read_sizes_bulk(folder):
    names, size, linked = [], 0, []
    while True:
        count = getattrlistbulk(folder, ctypes.byref(WANTED), BUFFER, len(BUFFER), 0)
        if count < 0:
            raise OSError(ctypes.get_errno(), "getattrlistbulk")
        if count == 0:
            return names, size, linked
        raw, start = BUFFER.raw, 0
        for _ in range(count):
            length, common, _, _, file, _, name_at, name_length, device, kind, inode = ENTRY.unpack_from(raw, start)
            if common != COMMON or (kind != VDIR and file != FILE):
                raise OSError(errno.ENOTSUP, "attributes missing")
            if kind == VDIR:
                name_start = start + NAME_REFERENCE + name_at
                names.append(raw[name_start : name_start + name_length - 1])
            else:
                links, allocated = LINKS_AND_BYTES.unpack_from(raw, start + ENTRY.size)
                if links > 1:
                    linked.append((device, inode, allocated))
                else:
                    size += allocated
            start += length


if sys.platform == "darwin":
    getattrlistbulk = ctypes.CDLL(None, use_errno=True).getattrlistbulk
    getattrlistbulk.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint64]


def read_sizes(folder):
    if sys.platform == "darwin":
        try:
            return read_sizes_bulk(folder)
        except OSError:  # a file system that cannot answer in bulk
            os.lseek(folder, 0, os.SEEK_SET)
    return read_sizes_lstat(folder)


def size_folder(path):
    """(subfolders, bytes, hard-linked files) of one folder, itself included."""
    try:
        folder = os.open(path, OPEN_DIR)
    except OSError:
        return [], unreadable_size(path), []
    try:
        names, size, linked = read_sizes(folder)
        return [path + b"/" + name for name in names], os.fstat(folder).st_blocks * 512 + size, linked
    except OSError:
        return [], unreadable_size(path), []
    finally:
        os.close(folder)


def unreadable_size(path):
    """macOS du leaves a folder it cannot list out of the total; GNU du counts the folder itself."""
    if sys.platform == "darwin":
        return 0
    try:
        return os.lstat(path).st_blocks * 512
    except OSError:
        return 0


def size_trees(paths):
    size, linked, pending = 0, set(), list(paths)
    while pending:
        folders, folder_size, folder_linked = size_folder(pending.pop())
        size += folder_size
        linked.update(folder_linked)
        pending += folders
    return size, linked


def kilobytes(path, run):
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode):
        return -(-info.st_blocks // 2)
    size, linked, level = 0, set(), [path]
    while level and len(level) < PIECES:
        folders = [size_folder(folder) for folder in level]
        level = [subfolder for subfolders, _, _ in folders for subfolder in subfolders]
        size += sum(folder_size for _, folder_size, _ in folders)
        linked.update(*(folder_linked for _, _, folder_linked in folders))
    if level:
        for piece_size, piece_linked in run(size_trees, [level[i::PIECES] for i in range(PIECES)]):
            size += piece_size
            linked |= piece_linked
    # A file with several names inside the tree takes its space once.
    return -(-(size + sum(allocated for _, _, allocated in linked)) // 1024)


# --- Artifact folders.


def subfolders(path):
    try:
        with os.scandir(path) as entries:
            return [path + b"/" + os.fsencode(entry.name) for entry in entries if entry.is_dir(follow_symlinks=False)]
    except OSError:
        return []


def is_artifact(path):
    return path[path.rfind(b"/") + 1 :] in ARTIFACTS


def artifacts_below(task):
    path, depth = task
    if is_artifact(path):
        return [path]
    if depth == 0:
        return []
    return [found for folder in subfolders(path) for found in artifacts_below((folder, depth - 1))]


def artifacts(depth, roots, run):
    home, kept = roots[0], tuple(roots[1:])

    def visible(folder):
        return folder != home + b"/Library" and (not folder.startswith(home + b"/.") or folder.startswith(kept))

    # Folders in find's order; each round replaces one by its subfolders, in place. Like find, a root that
    # is itself a symlink is not followed.
    line = [(root, depth) for root in roots if os.path.isdir(root) and not os.path.islink(root)]
    while True:
        open_folders = [task for task in line if task[1] and not is_artifact(task[0])]
        if not open_folders or len(line) >= PIECES * 4:
            break
        line = [
            step
            for path, left in line
            for step in (
                [(path, left)]
                if left == 0 or is_artifact(path)
                else [(folder, left - 1) for folder in subfolders(path) if visible(folder)]
            )
        ]
    return [found for part in run(artifacts_below, line) for found in part]


def main(command, *arguments):
    pool = None

    def run(function, tasks):
        nonlocal pool
        # fork: starting fresh interpreters would cost more than most scans.
        pool = pool or ProcessPoolExecutor(WORKERS, multiprocessing.get_context("fork"))
        return pool.map(function, tasks, chunksize=1 if len(tasks) <= PIECES else 8)

    arguments = [os.fsencode(argument) for argument in arguments]
    if command == "size":
        for path in arguments:
            print(kilobytes(path, run))
    elif command == "artifacts":
        for path in artifacts(int(arguments[0]), arguments[1:], run):
            sys.stdout.buffer.write(path + b"\n")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(*sys.argv[1:])
