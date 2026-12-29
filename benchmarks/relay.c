// Local TDL1 benchmark only. Run one case per process for independent peak RSS.
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <sodium.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

enum { HEADER = 16, NONCE = crypto_aead_xchacha20poly1305_ietf_NPUBBYTES,
       TAG = crypto_aead_xchacha20poly1305_ietf_ABYTES, OVERHEAD = HEADER + NONCE + TAG,
       ALIGNED = 65536 - OVERHEAD, MAX_PAYLOAD = 300000 - NONCE - TAG };
static unsigned char key[crypto_aead_xchacha20poly1305_ietf_KEYBYTES];
static unsigned char *plain;
static size_t payload, frames;
static int input, output;

static void check(int ok, const char *what) {
    if (!ok) { fprintf(stderr, "relay benchmark failed: %s\n", what); _exit(1); }
}

static uint64_t now(void) {
    struct timespec t;
    check(clock_gettime(CLOCK_MONOTONIC, &t) == 0, "clock");
    return (uint64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}

static void transfer(int fd, unsigned char *p, size_t left, int sending) {
    while (left) {
        ssize_t n = sending ? write(fd, p, left) : read(fd, p, left);
        if (n < 0 && errno == EINTR) continue;
        check(n > 0, sending ? "write" : "short response");
        left -= n;
        p += n;
    }
}

static void header(unsigned char *h, uint64_t seq) {
    memcpy(h, "TDL1", 4);
    for (int i = 0; i < 4; ++i) h[4+i] = (payload + NONCE + TAG) >> (8*i);
    for (int i = 0; i < 8; ++i) h[8+i] = seq >> (8*i);
}

static unsigned char *echo, *decoded;
static void receive(size_t seq) {
    unsigned char expected[HEADER];
    header(expected, seq);
    transfer(input, echo, payload + OVERHEAD, 0);
    check(memcmp(echo, expected, HEADER) == 0, "unexpected header or sequence");
    unsigned long long n;
    check(crypto_aead_xchacha20poly1305_ietf_decrypt(decoded, &n, NULL,
          echo + HEADER + NONCE, payload + TAG, echo, HEADER, echo + HEADER, key) == 0
          && n == payload && memcmp(decoded, plain, payload) == 0, "authentication or data mismatch");
}

static void *reader(void *unused) {
    (void)unused;
    for (size_t i = 0; i < frames; ++i) receive(i);
    return NULL;
}

static double cpu(struct rusage r) {
    return r.ru_utime.tv_sec + r.ru_stime.tv_sec + (r.ru_utime.tv_usec + r.ru_stime.tv_usec) / 1e6;
}

int main(int argc, char **argv) {
    if (argc < 3 || argc > 4 || (strcmp(argv[1], "serial") && strcmp(argv[1], "pipeline")) ||
        (strcmp(argv[2], "20") && strcmp(argv[2], "peak") && strcmp(argv[2], "test"))) {
        fprintf(stderr, "usage: relay-bench serial|pipeline 20|peak|test [payload_bytes]\n");
        return 2;
    }
    int parallel = !strcmp(argv[1], "pipeline"), paced = !strcmp(argv[2], "20");
    payload = ALIGNED;
    if (argc == 4) {
        char *end;
        payload = strtoul(argv[3], &end, 10);
        check(*end == 0 && payload && payload <= MAX_PAYLOAD, "payload range");
    }
    frames = !strcmp(argv[2], "test") ? 8 : (paced ? 100 : 256) * 1048576UL / payload;
    check(frames && frames <= 8192, "record count");
    int tx[2], rx[2];
    check(!pipe(tx) && !pipe(rx), "pipe");
    pid_t pid = fork();
    check(pid >= 0, "fork");
    if (!pid) {
        check(dup2(tx[0], 0) == 0 && dup2(rx[1], 1) == 1, "dup2");
        close(tx[0]); close(tx[1]); close(rx[0]); close(rx[1]);
        execl("build/tandem-relay", "tandem-relay", (char *)NULL);
        _exit(127);
    }
    close(tx[0]); close(rx[1]);
    input = rx[0]; output = tx[1];
    signal(SIGPIPE, SIG_IGN);
    alarm(30);
    check(sodium_init() >= 0, "sodium");
    randombytes_buf(key, sizeof key);
    plain = malloc(payload); decoded = malloc(payload);
    unsigned char *wire = malloc(payload + OVERHEAD);
    echo = malloc(payload + OVERHEAD);
    check(plain && decoded && wire && echo, "buffers");
    randombytes_buf(plain, payload);
    struct rusage before, after, child;
    check(!getrusage(RUSAGE_SELF, &before), "initial usage");
    uint64_t start = now();
    pthread_t thread;
    // Blocking pipes bound the queue. Only the reader touches echo and decoded.
    if (parallel) check(!pthread_create(&thread, NULL, reader, NULL), "reader");
    for (size_t i = 0; i < frames; ++i) {
        header(wire, i);
        randombytes_buf(wire + HEADER, NONCE);
        unsigned long long n;
        check(crypto_aead_xchacha20poly1305_ietf_encrypt(wire + HEADER + NONCE, &n,
              plain, payload, wire, HEADER, NULL, wire + HEADER, key) == 0 && n == payload + TAG, "encrypt");
        transfer(output, wire, payload + OVERHEAD, 1);
        if (!parallel) receive(i);
        if (paced) {
            uint64_t due = start + (i + 1) * payload * 1000000000ULL / (20 * 1048576);
            uint64_t t = now();
            while (t < due) {
                struct timespec delay = {0, (long)(due - t)};
                nanosleep(&delay, NULL);
                t = now();
            }
        }
    }
    close(output);
    if (parallel) check(!pthread_join(thread, NULL), "join");
    sodium_memzero(key, sizeof key);
    check(read(input, echo, 1) == 0, "trailing bytes");
    close(input);
    int status;
    check(waitpid(pid, &status, 0) == pid && WIFEXITED(status) && !WEXITSTATUS(status), "relay exit");
    double wall = (now() - start) / 1e9;
    check(!getrusage(RUSAGE_SELF, &after), "client usage");
    check(!getrusage(RUSAGE_CHILDREN, &child), "relay usage");
    double client = (cpu(after) - cpu(before)) * 100 / wall, relay = cpu(child) * 100 / wall;
#ifdef __APPLE__
    const double mib = 1048576.;
#else
    const double mib = 1024.;
#endif
    printf("%s %s payload=%zu wire=%zu frames=%zu MiB/s=%.2f client_cpu=%.2f%% relay_cpu=%.2f%% total=%.2f%% client_MiB=%.2f relay_MiB=%.2f\n",
           argv[1], argv[2], payload, payload + OVERHEAD, frames, frames * payload / 1048576. / wall,
           client, relay, client + relay, after.ru_maxrss / mib, child.ru_maxrss / mib);
    free(wire); free(plain); free(decoded); free(echo);
    return 0;
}
