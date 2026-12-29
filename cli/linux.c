#define _GNU_SOURCE
#include <arpa/inet.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#include "rights.h"

#define SNAPSHOT "/run/tandem-network/records"
static volatile sig_atomic_t stopping;
static void stop(int sig) { (void)sig; stopping=1; }
int32_t td_stopping(void) { return stopping; }

int32_t td_setup(uint32_t uid) {
    signal(SIGTERM,stop); signal(SIGINT,stop); signal(SIGPIPE,SIG_IGN);
    unlink(SNAPSHOT);
    return chown("/var/run/dev.yee94.tandem.sock",uid,-1)==0;
}

int32_t td_trusted(int fd,uint32_t uid) {
    struct ucred cred;
    socklen_t len=sizeof(cred);
    return !getsockopt(fd,SOL_SOCKET,SO_PEERCRED,&cred,&len) && len==sizeof(cred) && cred.uid==uid;
}

// The NSS module accepts the snapshot only while the publishing session holds its lock.
int32_t td_dns(const uint8_t *data,size_t size,uint16_t port) {
    (void)port;
    static int current=-1;
    int next=-1;
    if (size) {
        unlink(SNAPSHOT ".new");
        next=open(SNAPSHOT ".new",O_CREAT|O_EXCL|O_WRONLY|O_CLOEXEC,0644);
        if (next<0) return 0;
        if (flock(next,LOCK_EX|LOCK_NB) || fchmod(next,0644) || write(next,data,size)!=(ssize_t)size || rename(SNAPSHOT ".new",SNAPSHOT)) {
            close(next); unlink(SNAPSHOT ".new"); return 0;
        }
    } else unlink(SNAPSHOT);
    if (current>=0) close(current);
    current=next;
    return 1;
}
