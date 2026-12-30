// Inject a single write failure after a successful LAN transfer. Only the
// client under test is wrapped, leaving the CLI peer and broker untouched.
#include <stdatomic.h>
#include <sys/socket.h>
static ssize_t test_send(int, const void *, size_t, int);
static int test_connect(int, const struct sockaddr *, socklen_t);
#define connect test_connect
#define send test_send
#include "../native/td_connect.c"
#undef send
#undef connect

static atomic_bool no_lan;
void disable_lan(void) { atomic_store(&no_lan,true); }
static int test_connect(int fd, const struct sockaddr *addr, socklen_t n) {
    if (atomic_load(&no_lan) && addr->sa_family==AF_INET &&
        ((const struct sockaddr_in *)addr)->sin_addr.s_addr!=htonl(INADDR_LOOPBACK)) {
        errno=ENETUNREACH;
        return -1;
    }
    return connect(fd,addr,n);
}

static atomic_bool drop;
void drop_next_record(void) { atomic_store(&drop,true); }
static ssize_t test_send(int fd, const void *p, size_t len, int flags) {
    if (len>65 && !memcmp(p,"TDL1",4) && atomic_exchange(&drop,false)) {
        errno=EPIPE;
        return -1;
    }
    return send(fd,p,len,flags);
}
