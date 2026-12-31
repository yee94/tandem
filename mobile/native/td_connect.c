#include "td_mobile.h"
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <sodium.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

enum { OPEN=1, DATA, FIN, RESET, ACK, BEAT=9, LAN, HELLO, REPLY, CONFIRM };
enum { WIRE=65536, BODY=WIRE-65, SCREEN_MAX=1048577, WINDOW=8 };
typedef unsigned char Byte;
typedef struct { Byte *bytes; size_t size; } Flight;
typedef struct Link {
    struct Link *next;
    int app, relay, direct, port;
    int64_t expires;
    char header[1024], peer[133], target_host[256], *field[8], *host, *service;
    Byte fingerprint[32], signing[64], remote[32], rx[32], tx[32];
    Byte wire[WIRE], plain[WIRE], input[BODY];
    uint64_t sent, expected;
    bool opened, local_fin, remote_fin;
    bool cursor_supported, cursor_pending, extended;
    Byte cursor_mode;
    Flight pending[WINDOW];
    size_t count;
    int64_t progress;
    Byte *screen;
    size_t size, used;
    Byte *output;
    size_t offset, queued, capacity;
    int64_t drained;
} Link;

// The worker owns all descriptors. Refresh may shutdown the app end under
// this lock, but never closes an fd that could subsequently be reused.
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static Link *links;

static uint32_t get32(const Byte *p) {
    return p[0] | p[1]<<8 | p[2]<<16 | (uint32_t)p[3]<<24;
}
static uint64_t get64(const Byte *p) { return get32(p) | (uint64_t)get32(p+4)<<32; }
static void put32(Byte *p, uint32_t n) {
    for (int i=0; i<4; i++) p[i]=(Byte)(n>>(8*i));
}
static int64_t millis(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC,&t);
    return (int64_t)t.tv_sec*1000+t.tv_nsec/1000000;
}
static bool live(Link *l) {
    pthread_mutex_lock(&lock);
    bool ok=l->expires>time(NULL);
    pthread_mutex_unlock(&lock);
    return ok;
}
static bool hex(Byte *out, size_t n, const char *s) {
    return strspn(s,"0123456789abcdef")>=2*n &&
        sodium_hex2bin(out,n,s,2*n,NULL,NULL,NULL)==0;
}
static bool name_ok(const char *s, bool account) {
    size_t n=strlen(s);
    return n && n<=(account?32:63) && *s!='-' && s[n-1]!='-' &&
        strspn(s,account?"abcdefghijklmnopqrstuvwxyz0123456789-":
               "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-")==n;
}
static bool card(const char *s, Byte *key) {
    return strlen(s)>=70 && !strncmp(s,"td1.",4) && s[68]=='.' && name_ok(s+69,false) &&
        hex(key,32,s+4) && crypto_core_ed25519_is_valid_point(key)==1;
}
static bool member(const char *rows, const char *peer) {
    size_t n=strlen(peer);
    while (rows && *rows) {
        rows++;
        size_t len=strcspn(rows,"\n");
        if (len==n && !memcmp(rows,peer,n)) return true;
        rows+=len;
    }
    return false;
}
static bool endpoint(Link *l) {
    char *host=l->field[0], *port="8082", *colon=strchr(host,':');
    struct in6_addr ip;
    if (*host=='[') {
        char *end=strchr(++host,']');
        if (!end || (end[1] && end[1]!=':')) return false;
        *end=0;
        if (end[1]) port=end+2;
        if (inet_pton(AF_INET6,host,&ip)!=1) return false;
    } else if (colon && strchr(colon+1,':')) {
        if (inet_pton(AF_INET6,host,&ip)!=1) return false;
    } else {
        if (colon) { *colon=0; port=colon+1; }
        char copy[256], *rest=copy;
        strcpy(copy,host);
        while (rest) if (!name_ok(strsep(&rest,"."),false)) return false;
    }
    l->host=host;
    l->service=port;
    return *port && strlen(port)<=5 && !port[strspn(port,"0123456789")] && atoi(port)>0 && atoi(port)<=65535;
}
static bool configure(Link *l, const char *config, const char *peer) {
    size_t n=strcspn(config,"\n");
    if (n>=sizeof l->header || !card(peer,l->remote) || !member(config+n,peer)) return false;
    strcpy(l->peer,peer);
    crypto_generichash(l->fingerprint,32,(const Byte *)config,n,NULL,0);
    memcpy(l->header,config,n);
    char **f=l->field, *rest=l->header;
    for (int i=0;i<8;i++) {
        f[i]=strsep(&rest,"\t");
        if (!f[i] || !*f[i]) return false;
    }
    Byte pk[32], seed[32], mine[32];
    if (rest || strlen(f[0])>255 || !endpoint(l) || !name_ok(f[2],true) || !card(f[5],mine) ||
        !memcmp(mine,l->remote,32) || strlen(f[6])!=64 ||
        (strcmp(f[7],"relay") && strcmp(f[7],"split") && strcmp(f[7],"direct"))) return false;
    for (int i=1;i<=4;i++) if (i!=2 && (strlen(f[i])!=64 || !hex(pk,32,f[i]) ||
        crypto_core_ed25519_is_valid_point(pk)!=1)) return false;
    bool ok=hex(seed,32,f[6]) && !crypto_sign_seed_keypair(pk,l->signing,seed) && !memcmp(pk,mine,32);
    sodium_memzero(seed,sizeof seed);
    sodium_memzero(f[6],64);
    return ok;
}

void td_refresh(const char *config, int64_t expires) {
    Byte hash[32];
    size_t n=config?strcspn(config,"\n"):0;
    if (n && sodium_init()>=0) crypto_generichash(hash,32,(const Byte *)config,n,NULL,0);
    else n=0;
    pthread_mutex_lock(&lock);
    int64_t now=time(NULL);
    for (Link *l=links;l;l=l->next) {
        if (n && l->expires>now && expires>now && !sodium_memcmp(hash,l->fingerprint,32) &&
            member(config+n,l->peer)) l->expires=expires;
        else {
            l->expires=0;
            shutdown(l->app,SHUT_RDWR);
        }
    }
    pthread_mutex_unlock(&lock);
}

static bool prepare(int fd) {
#ifdef SO_NOSIGPIPE
    int one=1;
    if (setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&one,sizeof one)) return false;
#endif
    return !fcntl(fd,F_SETFD,FD_CLOEXEC);
}
static bool wait_io(Link *l, int fd, short event, int64_t until) {
    struct pollfd p[]={{fd,event,0},{l->app,0,0}};
    while (live(l)) {
        int64_t left=until-millis();
        if (left<=0) break;
        int n=poll(p,2,left>100?100:(int)left);
        if (n<0 && errno==EINTR) continue;
        if (n<0 || p[1].revents) break;
        if (n) return (p[0].revents&event) && live(l);
    }
    return false;
}
static bool transfer(Link *l, int fd, void *buf, size_t size, bool writing, int64_t until) {
    Byte *p=buf;
    while (size && live(l) && millis()<until) {
        ssize_t n=writing?send(fd,p,size,MSG_NOSIGNAL):recv(fd,p,size,0);
        if (n>0) { p+=n; size-=n; continue; }
        if (n<0 && errno==EINTR) continue;
        if (n<0 && (errno==EAGAIN || errno==EWOULDBLOCK) &&
            wait_io(l,fd,writing?POLLOUT:POLLIN,until)) continue;
        return false;
    }
    return !size;
}
static int dial(Link *l, const struct sockaddr *addr, socklen_t len, int64_t until) {
    if (!live(l)) return -1;
    int fd=socket(addr->sa_family,SOCK_STREAM,0), err=0, one=1;
    socklen_t size=sizeof err;
    if (fd<0) return -1;
    if (prepare(fd) && !fcntl(fd,F_SETFL,O_NONBLOCK) &&
        (!connect(fd,addr,len) || (errno==EINPROGRESS && wait_io(l,fd,POLLOUT,until) &&
        !getsockopt(fd,SOL_SOCKET,SO_ERROR,&err,&size) && !err))) {
        setsockopt(fd,IPPROTO_TCP,TCP_NODELAY,&one,sizeof one);
        return fd;
    }
    close(fd);
    return -1;
}
// A blocking platform resolver must not extend a lease or retain device keys.
typedef struct {
    char host[256], service[6];
    struct addrinfo *result;
    int notify;
    bool abandoned;
} Lookup;

static void *resolve(void *arg) {
    Lookup *q=arg;
    struct addrinfo hints={.ai_socktype=SOCK_STREAM,.ai_flags=AI_NUMERICSERV}, *list=NULL;
    if (getaddrinfo(q->host,q->service,&hints,&list)) list=NULL;
    pthread_mutex_lock(&lock);
    if (q->abandoned) {
        if (list) freeaddrinfo(list);
        free(q);
    } else {
        q->result=list;
        close(q->notify);
        q->notify=-1;
    }
    pthread_mutex_unlock(&lock);
    return NULL;
}
static bool coordinator(Link *l) {
    int pair[2];
    pthread_t tid;
    Lookup *q=calloc(1,sizeof *q);
    if (!q) return false;
    strcpy(q->host,l->host);
    strcpy(q->service,l->service);
    if (socketpair(AF_UNIX,SOCK_STREAM,0,pair)) { free(q); return false; }
    q->notify=pair[1];
    if (!prepare(pair[0]) || !prepare(pair[1]) || pthread_create(&tid,NULL,resolve,q)) {
        close(pair[0]); close(pair[1]); free(q);
        return false;
    }
    pthread_detach(tid);
    // Closing the resolver's socket wakes poll with EOF or POLLHUP.
    wait_io(l,pair[0],POLLIN,millis()+5000);
    close(pair[0]);
    pthread_mutex_lock(&lock);
    struct addrinfo *list=q->result;
    if (q->notify<0) free(q);
    else { q->abandoned=true; close(q->notify); }
    pthread_mutex_unlock(&lock);
    if (!list) return false;
    for (struct addrinfo *a=list;a && l->relay<0;a=a->ai_next)
        l->relay=dial(l,a->ai_addr,a->ai_addrlen,millis()+4000);
    freeaddrinfo(list);
    return l->relay>=0;
}

static bool seal(Link *l, const Byte *key, const char *text) {
    Byte pk[32], box[1028];
    size_t n=strlen(text);
    if (n>976 || crypto_sign_ed25519_pk_to_curve25519(pk,key) ||
        crypto_box_seal(box+4,(const Byte *)text,n,pk)) return false;
    put32(box,n+48);
    return transfer(l,l->relay,box,n+52,true,millis()+5000);
}
static bool receive_hex(Link *l, Byte *out, size_t n) {
    Byte box[176], pk[32], sk[32];
    char text[129]={0};
    int64_t until=millis()+5000;
    if (!transfer(l,l->relay,box,4,false,until) || get32(box)!=2*n+48 ||
        !transfer(l,l->relay,box,2*n+48,false,until)) return false;
    bool ok=!crypto_sign_ed25519_sk_to_curve25519(sk,l->signing) && !crypto_scalarmult_base(pk,sk) &&
        !crypto_box_seal_open((Byte *)text,box,2*n+48,pk,sk) && hex(out,n,text);
    sodium_memzero(sk,sizeof sk);
    return ok;
}
static bool handshake(Link *l, Byte *secret) {
    char **f=l->field, body[1024], challenge[65], local[75], remote[65], proof[129];
    Byte pin[32], nonce[32], sig[64], pk[32], peer[32], signal;
    if (!transfer(l,l->relay,nonce,32,false,millis()+5000) || !hex(pin,32,f[1])) return false;
    sodium_bin2hex(challenge,sizeof challenge,nonce,32);
    int n=snprintf(body,sizeof body,"TDP2/host-v1/tcp|%s|%s|%s|connect|%s",f[1],f[5],l->peer,challenge);
    if (n<0 || n>894 || crypto_sign_detached(sig,NULL,(Byte *)body,n,l->signing)) return false;
    body[n]='|';
    sodium_bin2hex(body+n+1,129,sig,64);
    if (!seal(l,pin,body) || !transfer(l,l->relay,&signal,1,false,millis()+8000) || signal!='2' ||
        crypto_kx_keypair(pk,secret)) return false;
    sodium_bin2hex(local,sizeof local,pk,32);
    if (!l->port) strcat(local,"|screen-v1");
    if (!seal(l,l->remote,local) || !receive_hex(l,peer,32)) return false;
    local[64]=0;
    sodium_bin2hex(remote,sizeof remote,peer,32);
    n=snprintf(body,sizeof body,"Tandem/TDP2/tcp|%s|%s|%s|%s|%s|%s|%s|%s|%s",
        f[1],f[2],f[3],f[4],l->port?"host-v1":"screen-v1",f[5],l->peer,local,remote);
    if (n<0 || (size_t)n>=sizeof body || crypto_sign_detached(sig,NULL,(Byte *)body,n,l->signing)) return false;
    sodium_bin2hex(proof,sizeof proof,sig,64);
    return seal(l,l->remote,proof) && receive_hex(l,sig,64) &&
        !crypto_sign_verify_detached(sig,(Byte *)body,n,l->remote) &&
        !crypto_kx_client_session_keys(l->rx,l->tx,pk,secret,peer) && live(l);
}

// TDL1 authenticates its entire header as AAD. TDP2 controls use a cursor,
// while stream records share one sequence space across both TCP paths.
static size_t pack(Link *l, Byte kind, uint32_t id, uint64_t seq, const Byte *data, size_t n) {
    Byte *w=l->wire, *b=l->plain;
    if (n>BODY) return 0;
    memcpy(w,"TDL1",4);
    put32(w+4,n+49);
    put32(w+8,seq);
    put32(w+12,seq>>32);
    randombytes_buf(w+16,24);
    memcpy(b,"TDP2",4);
    b[4]=kind;
    put32(b+5,id);
    if (n) memcpy(b+9,data,n);
    if (crypto_aead_xchacha20poly1305_ietf_encrypt(w+40,NULL,b,n+9,w,16,NULL,w+16,l->tx)) return 0;
    return n+65;
}
static int unpack(Link *l, int fd, int64_t until) {
    Byte *w=l->wire;
    if (!transfer(l,fd,w,16,false,until) || memcmp(w,"TDL1",4)) return -1;
    uint32_t n=get32(w+4);
    if (n<49 || n>WIRE-16 || !transfer(l,fd,w+16,n,false,until) ||
        crypto_aead_xchacha20poly1305_ietf_decrypt(l->plain,NULL,NULL,w+40,n-24,w,16,w+16,l->rx) ||
        memcmp(l->plain,"TDP2",4)) return -1;
    return (int)n-49;
}
static bool control(Link *l, int fd, Byte kind, const Byte *nonce, int64_t until) {
    size_t size=pack(l,kind,0,nonce?0:l->expected,nonce,nonce?16:0);
    return size && transfer(l,fd,l->wire,size,true,until);
}
static bool authenticate_path(Link *l, int fd) {
    Byte nonce[16];
    randombytes_buf(nonce,16);
    int64_t until=millis()+600;
    if (!control(l,fd,HELLO,nonce,until) || unpack(l,fd,until)!=32 || get64(l->wire+8) ||
        l->plain[4]!=REPLY || get32(l->plain+5) || sodium_memcmp(nonce,l->plain+9,16)) return false;
    memcpy(nonce,l->plain+25,16);
    return control(l,fd,CONFIRM,nonce,until);
}
static int candidate(Link *l, const Byte *p, bool v6, int64_t until) {
    uint32_t port=get32(p+16);
    if (port<1024 || port>65535) return -1;
    if (!v6) {
        if (get64(p) || get32(p+12)!=0xffff) return -1;
        if (!p[11] || p[11]==127 || p[11]>=224 || (p[11]==169 && p[10]==254) ||
            get32(p+8)==0xac110001) return -1;
        struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(port)};
        a.sin_addr.s_addr=htonl(get32(p+8));
        return dial(l,(struct sockaddr *)&a,sizeof a,until);
    }
    if ((p[7]&0xe0)!=0x20 && (p[7]&0xfe)!=0xfc) return -1;
    struct sockaddr_in6 a={.sin6_family=AF_INET6,.sin6_port=htons(port)};
    for (int i=0;i<16;i++) a.sin6_addr.s6_addr[i]=p[i^7];
    return dial(l,(struct sockaddr *)&a,sizeof a,until);
}
// Only promote before sending application data. This avoids mixing in-flight
// relay and direct records and limits each authenticated offer to one attempt.
static bool prefer_direct(Link *l) {
    if (!strcmp(l->field[7],"relay")) return true;
    if (!wait_io(l,l->relay,POLLIN,millis()+2000)) return live(l);
    int n=unpack(l,l->relay,millis()+5000);
    if (n<=0 || n>320 || n%20 || l->plain[4]!=LAN || get32(l->plain+5)) return false;
    Byte offers[320];
    memcpy(offers,l->plain+9,n);
    for (int v6=0;v6<2;v6++) {
        int64_t until=millis()+600;
        for (int i=0;i<n && live(l);i+=20) {
            int64_t now=millis();
            if (now>=until) break;
            int fd=candidate(l,offers+i,v6,now+250<until?now+250:until);
            if (fd<0) continue;
            if (authenticate_path(l,fd)) { l->direct=fd; return true; }
            close(fd);
        }
    }
    return live(l);
}
static void retire(Link *l, size_t count) {
    for (size_t i=0;i<count;i++) free(l->pending[i].bytes);
    l->count-=count;
    memmove(l->pending,l->pending+count,l->count*sizeof(Flight));
    l->progress=millis();
}
static bool fallback(Link *l) {
    close(l->direct);
    l->direct=-1;
    int64_t until=millis()+5000;
    for (size_t i=0;i<l->count;i++) {
        Flight f=l->pending[i];
        if (!transfer(l,l->relay,f.bytes,f.size,true,until)) return false;
    }
    retire(l,l->count);
    return true;
}
static bool emit(Link *l, Byte kind, uint32_t id, const Byte *data, size_t n) {
    size_t size=pack(l,kind,id,l->sent++,data,n);
    if (!size) return false;
    if (l->direct<0) return transfer(l,l->relay,l->wire,size,true,millis()+5000);
    if (l->count==WINDOW) return false;
    Byte *copy=malloc(size);
    if (!copy) return false;
    memcpy(copy,l->wire,size);
    if (!l->count) l->progress=millis();
    l->pending[l->count++]=(Flight){copy,size};
    return transfer(l,l->direct,l->wire,size,true,millis()+2000) || fallback(l);
}

static bool screen_valid(const Byte *p, size_t n) {
    if (p[0]==1) return n>4 && n<=524289 && p[1]==255 && p[2]==216;
    if (p[0]==21) return n>15 && n<=49167 && p[1]<=1 && !p[2] &&
        get32(p+7)<=(p[1]?8388608:65536) && (uint64_t)get32(p+11)+n-15<=get32(p+7);
    if (n<22 || p[0]!=2 || memcmp(p+1,"TR\1\1",4) || p[5]>=8 || memcmp(p+17,"\0\0\0\1",4)) return false;
    unsigned w=p[7]*256+p[8], h=p[9]*256+p[10];
    return w && w<=4096 && h && h<=4096;
}
// Keep draining requests when the caller writes a burst before reading its
// response. Stop polling network input at the high water mark for backpressure.
static bool flush_app(Link *l) {
    while (l->queued && live(l)) {
        ssize_t n=send(l->app,l->output+l->offset,l->queued,MSG_NOSIGNAL);
        if (n<0 && errno==EINTR) continue;
        if (n<0 && (errno==EAGAIN || errno==EWOULDBLOCK)) return true;
        if (n<=0) return false;
        l->offset+=n;
        l->queued-=n;
        l->drained=millis();
    }
    if (l->remote_fin) shutdown(l->app,SHUT_WR);
    return true;
}
static bool queue_app(Link *l, const Byte *data, size_t n) {
    if (!l->queued) { l->offset=0; l->drained=millis(); }
    if (l->offset+l->queued+n>l->capacity) {
        if (l->queued && l->offset) memmove(l->output,l->output+l->offset,l->queued);
        l->offset=0;
        if (l->queued+n>l->capacity) {
            size_t cap=(l->queued+n+WIRE-1)/WIRE*WIRE;
            Byte *buf=realloc(l->output,cap);
            if (!buf) return false;
            l->output=buf;
            l->capacity=cap;
        }
    }
    memcpy(l->output+l->offset+l->queued,data,n);
    l->queued+=n;
    return flush_app(l);
}
static bool deliver(Link *l, Byte kind, uint32_t id, Byte *data, size_t n) {
    if (l->port) {
        if (id!=1 || l->remote_fin) return false;
        if (!l->opened) {
            l->opened=kind==OPEN && !n;
            return l->opened;
        }
        if (kind==FIN && !n) {
            l->remote_fin=true;
            if (!l->queued) shutdown(l->app,SHUT_WR);
            return true;
        }
        return kind==DATA && n && queue_app(l,data,n);
    }
    if (kind!=DATA || !n || id>SCREEN_MAX || l->used+n>id || (l->used && id!=l->size)) return false;
    if (!l->used) {
        Byte *buf=realloc(l->screen,id+4);
        if (!buf) return false;
        l->screen=buf;
        l->size=id;
        put32(buf,id);
    }
    memcpy(l->screen+4+l->used,data,n);
    l->used+=n;
    if (l->used<id) return true;
    l->used=0;
    const Byte *frame=l->screen+4;
    if (!screen_valid(frame,id)) return false;
    // Older hosts terminate the entire session on unknown input types.
    if (frame[0]==2) {
        l->extended=frame[6]==1;
        l->cursor_supported=frame[15]==1;
    } else if (frame[0]==1) {
        l->extended=id>=11 && !memcmp(frame+3,"\xff\xef\0\6TDR\1",8);
        l->cursor_supported=l->extended && id>=19 && !memcmp(frame+11,"\xff\xef\0\6TDC\1",8);
    }
    return queue_app(l,l->screen,id+4);
}
static bool receive(Link *l, int fd) {
    bool direct=fd==l->direct;
    int n=unpack(l,fd,millis()+(direct?2000:5000));
    if (n<0) return direct && fallback(l);
    uint64_t seq=get64(l->wire+8);
    Byte kind=l->plain[4];
    uint32_t id=get32(l->plain+5);
    if (kind==LAN) return !direct && !id && n>0 && n<=320 && n%20==0;
    if (kind==BEAT) return !direct && !id && !n;
    if (kind==ACK) {
        if (!direct || n || id || seq>l->sent) return false;
        uint64_t first=l->sent-l->count;
        if (seq>first) retire(l,seq-first);
        return true;
    }
    if (kind<OPEN || kind>RESET || seq>l->expected) return false;
    if (seq==l->expected) {
        if (!deliver(l,kind,id,l->plain+9,n)) return false;
        l->expected++;
    }
    return !direct || control(l,fd,ACK,NULL,millis()+2000) || fallback(l);
}
static bool from_app(Link *l) {
    if (!l->port) {
        // All viewer messages (including clipboard chunks) fit one record.
        int64_t until=millis()+5000;
        if (!transfer(l,l->app,l->input,4,false,until)) return false;
        uint32_t n=get32(l->input);
        if (!n || n>49167 || !transfer(l,l->app,l->input,n,false,until)) return false;
        if (l->input[0]==23 && n==2) {
            l->cursor_mode=l->input[1];
            l->cursor_pending=true;
            return true;
        }
        if (l->input[0]>=19 && !l->extended) return true;
        return emit(l,DATA,n,l->input,n);
    }
    ssize_t n=recv(l->app,l->input,BODY,0);
    if (n<0) return errno==EINTR || errno==EAGAIN || errno==EWOULDBLOCK;
    l->local_fin=!n;
    return emit(l,n?DATA:FIN,1,l->input,n);
}
static bool valid_target_host(const char *host) {
    size_t n=strlen(host);
    if (!n || n>255) return false;
    bool has_colon=strchr(host,':')!=NULL;
    if (!has_colon && (host[0]=='.' || host[n-1]=='.' || host[0]=='-' || host[n-1]=='-')) return false;
    char prev=0;
    for (size_t i=0;i<n;i++) {
        char c=host[i];
        bool ok=(c>='a' && c<='z') || (c>='0' && c<='9') || c=='-' || c=='.' || (has_colon && c==':');
        if (!ok || (!has_colon && prev=='.' && c=='.')) return false;
        prev=c;
    }
    return true;
}
static void pump(Link *l) {
    Byte open_payload[258]={(Byte)l->port,(Byte)(l->port>>8)};
    size_t open_len=2;
    if (l->target_host[0]) {
        size_t n=strlen(l->target_host);
        if (n>255) return;
        memcpy(open_payload+2,l->target_host,n);
        open_len+=n;
    }
    if (l->port && !emit(l,OPEN,1,open_payload,open_len)) return;
    int64_t beat=millis(), last=beat;
    while (live(l) && !(l->local_fin && l->remote_fin && !l->count && !l->queued)) {
        int64_t now=millis();
        if (now-last>30000 || (l->port && !l->opened && now-beat>8000)) return;
        if (l->queued && now-l->drained>5000) return;
        if (now-beat>=10000) {
            if (!control(l,l->relay,BEAT,NULL,now+5000)) return;
            beat=now;
        }
        if (l->count && now-l->progress>=2000 && !fallback(l)) return;
        if (l->cursor_supported && l->cursor_pending && l->count<WINDOW) {
            Byte mode[]={23,l->cursor_mode};
            if (!emit(l,DATA,2,mode,2)) return;
            l->cursor_pending=false;
        }
        bool input=(!l->port || l->opened) && !l->local_fin && l->count<WINDOW;
        bool read_net=l->queued<8*WIRE;
        short events=(input?POLLIN:0) | (l->queued?POLLOUT:0);
        struct pollfd p[]={{read_net?l->relay:-1,POLLIN,0},{read_net?l->direct:-1,POLLIN,0},{l->app,events,0}};
        int n=poll(p,3,100);
        if (n<0 && errno==EINTR) continue;
        if (n<0 || !live(l)) return;
        for (int i=0;i<2;i++) if (p[i].revents) {
            if (!receive(l,p[i].fd)) return;
            last=millis();
        }
        if ((p[2].revents&POLLOUT) && !flush_app(l)) return;
        if ((p[2].revents&(POLLIN|POLLERR|POLLHUP|POLLNVAL)) && (!input || !from_app(l))) return;
    }
}

static void *worker(void *arg) {
    Link *l=arg;
    Byte secret[32];
    bool ready=live(l) && coordinator(l) && handshake(l,secret);
    sodium_memzero(secret,sizeof secret);
    sodium_memzero(l->signing,sizeof l->signing);
    if (ready && prefer_direct(l)) pump(l);
    pthread_mutex_lock(&lock);
    Link **slot=&links;
    while (*slot!=l) slot=&(*slot)->next;
    *slot=l->next;
    pthread_mutex_unlock(&lock);
    close(l->app);
    if (l->direct>=0) close(l->direct);
    if (l->relay>=0) close(l->relay);
    retire(l,l->count);
    free(l->screen);
    free(l->output);
    sodium_memzero(l,sizeof *l);
    free(l);
    return NULL;
}

int td_connect_target(const char *config, const char *peer_card, const char *host, int port, int64_t expires) {
    if (!config || !peer_card || port<0 || port>65535 || expires<=time(NULL) || sodium_init()<0) return -1;
    if (host && *host && (!port || !valid_target_host(host))) return -1;
    Link *l=calloc(1,sizeof *l);
    if (!l) return -1;
    int pair[2];
    pthread_t thread;
    if (!configure(l,config,peer_card) || socketpair(AF_UNIX,SOCK_STREAM,0,pair)) goto fail;
    l->app=pair[1];
    l->relay=l->direct=-1;
    l->expires=expires;
    l->port=port;
    if (host && *host) strcpy(l->target_host,host);
    if (prepare(pair[0]) && prepare(pair[1]) && !fcntl(pair[1],F_SETFL,O_NONBLOCK)) {
        pthread_mutex_lock(&lock);
        l->next=links;
        links=l;
        if (!pthread_create(&thread,NULL,worker,l)) {
            pthread_detach(thread);
            pthread_mutex_unlock(&lock);
            return pair[0];
        }
        links=l->next;
        pthread_mutex_unlock(&lock);
    }
    close(pair[0]);
    close(pair[1]);
fail:
    sodium_memzero(l,sizeof *l);
    free(l);
    return -1;
}

int td_connect(const char *config, const char *peer_card, int port, int64_t expires) {
    return td_connect_target(config, peer_card, NULL, port, expires);
}
