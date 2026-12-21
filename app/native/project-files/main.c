#define _DARWIN_C_SOURCE
#include <sys/types.h>
#include <sys/stat.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define READ_LIMIT (512u * 1024u)
#define WRITE_LIMIT (8u * 1024u * 1024u)
#define LIST_LIMIT (1024u * 1024u)

static void fail(void) {
    perror("project file operation refused");
    exit(1);
}
static void refuse(void) {
    errno = EPERM;
    fail();
}
static void allwrite(int fd, const void *data, size_t length) {
    const unsigned char *cursor = data;
    while (length) {
        ssize_t written = write(fd, cursor, length);
        if (written < 0 && errno == EINTR) continue;
        if (written <= 0) fail();
        cursor += written;
        length -= (size_t)written;
    }
}
static ssize_t retryread(int fd, void *buffer, size_t length) {
    ssize_t result;
    do { result = read(fd, buffer, length); } while (result < 0 && errno == EINTR);
    if (result < 0) fail();
    return result;
}

static int parent_fd = -1;
static char staging[64];
static void cleanup(void) {
    if (parent_fd >= 0) unlinkat(parent_fd, staging, 0);
}

static int same_revision(struct stat a, struct stat b) {
#ifdef __APPLE__
    #define CTIME st_ctimespec
#else
    #define CTIME st_ctim
#endif
    return a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_size == b.st_size &&
        a.CTIME.tv_sec == b.CTIME.tv_sec && a.CTIME.tv_nsec == b.CTIME.tv_nsec && b.st_nlink == 1;
}

int main(int argc, char **argv) {
    if ((argc != 3 && argc != 4 && argc != 5) || strlen(argv[2]) > 4096 || argv[2][0] == '/') refuse();
    struct stat root;
    if (fstat(3, &root) < 0) fail();
    if (!S_ISDIR(root.st_mode)) refuse();

    char *copy = strdup(argv[2]);
    if (!copy) fail();
    int parent = dup(3);
    if (parent < 0) fail();
    char *save = NULL, *part = strtok_r(copy, "/", &save), *next;
    if (!part) part = ".";
    // Every ancestor is opened relative to an already held directory. A symlink swap
    // can make this fail, but cannot make the next lookup follow an outside pathname.
    while ((next = strtok_r(NULL, "/", &save))) {
        if (!strcmp(part, ".") || !strcmp(part, "..")) refuse();
        int directory = openat(parent, part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (directory < 0) fail();
        close(parent);
        parent = directory;
        part = next;
    }
    if (!strcmp(part, "..")) refuse();
    int listing = !strcmp(argv[1], "list");
    int tailing = !strcmp(argv[1], "tail");
    int reading = !strcmp(argv[1], "read") || tailing;
    int writing = !strcmp(argv[1], "write");
    if (!listing && !reading && !writing) refuse();
    if (!strcmp(part, ".") && !listing) refuse();
    int flags = listing ? O_RDONLY | O_DIRECTORY : reading ? O_RDONLY : O_RDWR;
    // O_NONBLOCK ensures a FIFO/device cannot hold the app waiting for a peer.
    int fd = openat(parent, part, flags | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC, 0600);
    int creating = fd < 0 && errno == ENOENT && writing && argc != 5;
    if (fd < 0 && !creating) fail();
    struct stat st = {0};
    if (!creating && fstat(fd, &st) < 0) fail();
    if (writing) {
        if (argc < 4) refuse();
        if (!creating && (!S_ISREG(st.st_mode) || st.st_nlink != 1 || st.st_size < 0)) refuse();
        // IPC supplies the exact UTF-8 bytes originally loaded, then the proposed bytes.
        if (argc == 5) {
            char *end;
            long expected = strtol(argv[3], &end, 10);
            if (*end || expected < 0 || expected > WRITE_LIMIT || st.st_size != expected) refuse();
            unsigned char prior[16384], actual[16384];
            while (expected) {
                ssize_t n = retryread(0, prior, expected < 16384 ? (size_t)expected : sizeof prior);
                if (!n || retryread(fd, actual, n) != n || memcmp(prior, actual, n)) refuse();
                expected -= n;
            }
        }
        if (atexit(cleanup)) fail();
#ifdef __linux__
        // Ubuntu 22.04 predates glibc's arc4random. Keep exclusive creation
        // and fail closed if the kernel cannot supply a random suffix.
        unsigned int suffix;
        if (getentropy(&suffix, sizeof suffix) != 0) fail();
        snprintf(staging, sizeof staging, ".bimax-save-%ld-%u", (long)getpid(), suffix);
#else
        snprintf(staging, sizeof staging, ".bimax-save-%ld-%u", (long)getpid(), arc4random());
#endif
        int temp = openat(parent, staging, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_CLOEXEC, 0600);
        if (temp < 0) fail();
        parent_fd = parent;
        unsigned char buffer[16384];
        size_t length = 0;
        for (;;) {
            ssize_t count = retryread(0, buffer, sizeof buffer);
            if (!count) break;
            length += (size_t)count;
            if (length > WRITE_LIMIT) refuse();
            allwrite(temp, buffer, count);
        }
        if (argc >= 4 && length != strtoul(argv[argc - 1], NULL, 10)) refuse();
        if (!creating && fchmod(temp, st.st_mode & 0777) < 0) fail();
        if (fsync(temp) < 0 || close(temp) < 0) fail();
        if (creating) {
            if (linkat(parent, staging, parent, part, 0) < 0) fail();
            cleanup();
        } else {
            struct stat current;
            if (fstatat(parent, part, &current, AT_SYMLINK_NOFOLLOW) < 0 ||
                !same_revision(st, current)) refuse();
            if (renameat(parent, staging, parent, part) < 0) fail();
        }
        parent_fd = -1;
        return 0;
    }
    close(parent);
    if (listing) {
        DIR *directory = fdopendir(fd);
        if (!directory) fail();
        size_t total = 0;
        struct dirent *entry;
        errno = 0;
        while ((entry = readdir(directory))) {
            if (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, "..")) continue;
            size_t length = strlen(entry->d_name) + 1;
            total += length + 1;
            if (total > LIST_LIMIT) refuse();
            struct stat item;
            if (fstatat(dirfd(directory), entry->d_name, &item, AT_SYMLINK_NOFOLLOW) < 0) fail();
            unsigned char kind = S_ISDIR(item.st_mode) ? 1 : 0;
            allwrite(1, &kind, 1);
            allwrite(1, entry->d_name, length);
            errno = 0;
        }
        if (errno) fail();
        if (closedir(directory) < 0) fail();
    } else {
        // In particular, never truncate a link or special file before validating it.
        if (!S_ISREG(st.st_mode) || st.st_nlink != 1 || st.st_size < 0) refuse();
        if (reading) {
            if (tailing && st.st_size > READ_LIMIT && lseek(fd, st.st_size - READ_LIMIT, SEEK_SET) < 0) fail();
            uint64_t size = (uint64_t)st.st_size;
            unsigned char header[8];
            for (int i = 7; i >= 0; i--) { header[i] = (unsigned char)(size & 255); size >>= 8; }
            allwrite(1, header, 8);
            unsigned char buffer[16384];
            size_t left = READ_LIMIT;
            while (left) {
                ssize_t length = retryread(fd, buffer, left < sizeof buffer ? left : sizeof buffer);
                if (!length) break;
                allwrite(1, buffer, (size_t)length);
                left -= (size_t)length;
            }
        }
        if (close(fd) < 0) fail();
    }
    free(copy);
    return 0;
}
