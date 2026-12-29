#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <nss.h>
#include <stdint.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

// glibc loads this inside arbitrary processes. No allocation, IPC waits or resolver calls.
struct entry { uint8_t hi,lo; char name[254]; };
struct result { struct gaih_addrtuple tuple; char name[254]; char *list[2]; };

static enum nss_status lookup(const char *name,char *buf,size_t len,struct result **out,int *err,int *herr) {
    size_t n=strnlen(name,255);
    if (n && name[n-1]=='.') --n;
    if (!n || n>253 || !memchr(name,'.',n)) goto miss;
    int fd=open("/run/tandem-network/records",O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);
    if (fd<0) goto miss;
    struct stat st;
    if (fstat(fd,&st) || st.st_uid || !S_ISREG(st.st_mode) || (st.st_mode&022) || st.st_size>512*256 ||
        !flock(fd,LOCK_SH|LOCK_NB) || errno!=EWOULDBLOCK) { close(fd); goto miss; }
    struct entry entries[16];
    ssize_t bytes;
    while ((bytes=read(fd,entries,sizeof(entries)))>0) {
        for (size_t i=0;i<(size_t)bytes/sizeof(struct entry);i++) {
            struct entry *e=&entries[i];
            if (e->name[n] || strncasecmp(name,e->name,n)) continue;
            close(fd);
            size_t pad=(-(uintptr_t)buf)%_Alignof(struct result);
            if (len<pad+sizeof(struct result)) { *err=ERANGE; *herr=NETDB_INTERNAL; return NSS_STATUS_TRYAGAIN; }
            struct result *r=(void *)(buf+pad);
            memset(r,0,sizeof(*r)); memcpy(r->name,e->name,n);
            r->tuple.family=AF_INET; r->tuple.name=r->name;
            memcpy(r->tuple.addr,(uint8_t[]){127,83,e->hi,e->lo},4);
            r->list[0]=(char *)r->tuple.addr;
            *out=r; return NSS_STATUS_SUCCESS;
        }
    }
    close(fd);
miss:
    *err=ENOENT; *herr=HOST_NOT_FOUND; return NSS_STATUS_UNAVAIL;
}

enum nss_status _nss_tandem_gethostbyname4_r(const char *name,struct gaih_addrtuple **pat,char *buf,size_t len,int *err,int *herr,int32_t *ttl) {
    struct result *r;
    enum nss_status status=lookup(name,buf,len,&r,err,herr);
    if (status==NSS_STATUS_SUCCESS) {
        if (*pat) **pat=r->tuple; else *pat=&r->tuple;
        if (ttl) *ttl=1;
    }
    return status;
}

enum nss_status _nss_tandem_gethostbyname3_r(const char *name,int af,struct hostent *host,char *buf,size_t len,int *err,int *herr,int32_t *ttl,char **canon) {
    struct result *r;
    enum nss_status status=lookup(name,buf,len,&r,err,herr);
    if (status==NSS_STATUS_SUCCESS) {
        if (af!=AF_INET) { *err=ENOENT; *herr=NO_DATA; return NSS_STATUS_NOTFOUND; }
        *host=(struct hostent){r->name,r->list+1,AF_INET,4,r->list};
        if (ttl) *ttl=1;
        if (canon) *canon=r->name;
    }
    return status;
}

enum nss_status _nss_tandem_gethostbyname2_r(const char *name,int af,struct hostent *host,char *buf,size_t len,int *err,int *herr) {
    return _nss_tandem_gethostbyname3_r(name,af,host,buf,len,err,herr,NULL,NULL);
}

enum nss_status _nss_tandem_gethostbyname_r(const char *name,struct hostent *host,char *buf,size_t len,int *err,int *herr) {
    return _nss_tandem_gethostbyname2_r(name,AF_INET,host,buf,len,err,herr);
}
