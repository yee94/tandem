#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE
#endif
#include "td_mobile.h"
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

enum { FIN=1, SYN=2, RST=4, PUSH=8, ACK=16 };
enum { LIMIT=128, WINDOW=32768, MSS=1200, RTO=300 };

typedef struct route {
    struct route *next;
    uint32_t ip;
    int port; // zero preserves the machine's requested port
    char *card;
    char *host; // optional remote host for non-loopback alias routes
} route;

typedef struct {
    uint32_t client, server;
    uint16_t src, dst;
} tuple;

typedef struct {
    tuple key;
    route *target;
    int fd, mss, window, pending_ack;
    uint32_t next, base; // next client sequence and oldest unacknowledged reply
    int established, client_fin, shutdown_sent, eof, fin_sent, fin_acked;
    int64_t last, timer, probe;
    int retries;
    // Input accepts a contiguous prefix only. A gap elicits a duplicate ACK.
    // Output retains even sent bytes until a cumulative ACK covers them.
    int queued, buffered, sent;
    uint8_t up[WINDOW], down[WINDOW];
} flow;

struct td_tun {
    char *config, *table;
    route *routes;
    int64_t expires;
    flow *slots[LIMIT];
    int cursor, resets;
    uint8_t reset[LIMIT][40];
};

static int64_t millis(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec*1000 + ts.tv_nsec/1000000;
}

static uint16_t get16(const uint8_t *p) { return (p[0]<<8) | p[1]; }
static uint32_t get32(const uint8_t *p) { return ((uint32_t)get16(p)<<16) | get16(p+2); }
static void put16(uint8_t *p, uint16_t n) { p[0]=n>>8; p[1]=n; }
static void put32(uint8_t *p, uint32_t n) { put16(p,n>>16); put16(p+2,n); }

static uint16_t checksum(const uint8_t *p, int len, uint32_t sum) {
    for (; len>=2; len-=2, p+=2) sum+=get16(p);
    if (len) sum+=*p<<8;
    while (sum>>16) sum=(sum&65535)+(sum>>16);
    return (uint16_t)~sum;
}

static uint32_t pseudo(tuple k, int len) {
    return (k.client>>16)+(k.client&65535)+(k.server>>16)+(k.server&65535)+6+len;
}

static int packet(uint8_t *p, tuple k, uint32_t seq, uint32_t ack, int flags,
                  int window, const uint8_t *data, int len) {
    int head=(flags&SYN) ? 44 : 40;
    memset(p,0,head);
    p[0]=0x45;
    put16(p+2,head+len);
    p[6]=0x40;
    p[8]=64;
    p[9]=6;
    put32(p+12,k.server);
    put32(p+16,k.client);
    put16(p+10,checksum(p,20,0));
    put16(p+20,k.dst);
    put16(p+22,k.src);
    put32(p+24,seq);
    put32(p+28,ack);
    p[32]=(head-20)<<2;
    p[33]=flags;
    put16(p+34,window);
    if (flags&SYN) { p[40]=2; p[41]=4; put16(p+42,MSS); }
    if (len) memcpy(p+head,data,len);
    put16(p+36,checksum(p+20,head+len-20,pseudo(k,head+len-20)));
    return head+len;
}

static void reset(td_tun *t, tuple k, uint32_t seq, uint32_t ack, int flags) {
    if (t->resets<LIMIT) packet(t->reset[t->resets++],k,seq,ack,RST|flags,0,NULL,0);
}

static void drop(td_tun *t, int i, int abortive) {
    flow *f=t->slots[i];
    if (!f) return;
    if (abortive) reset(t,f->key,f->base+f->sent+f->fin_sent+(!f->established && f->timer),f->next,ACK);
    close(f->fd);
    free(f);
    t->slots[i]=NULL;
}

static route *lookup(td_tun *t, uint32_t ip) {
    for (route *r=t->routes; r; r=r->next) if (r->ip==ip) return r;
    return NULL;
}

static void parse_route(td_tun *t, char *line) {
    char *col[8]={line};
    for (int i=1;i<7;i++) {
        char *tab=strchr(col[i-1],'\t');
        if (!tab) return;
        *tab=0;
        col[i]=tab+1;
    }
    char *extra=strchr(col[6],'\t');
    if (extra) {
        *extra=0;
        col[7]=extra+1;
        if (!*col[7] || strchr(col[7],'\t')) return;
    }
    struct in_addr addr;
    if (!*col[0] || !*col[2] || !*col[5] || inet_pton(AF_INET,col[1],&addr)!=1) return;
    uint32_t ip=ntohl(addr.s_addr);
    if (ip<0xc6120010u || ip>=0xc6120010u+65500 || lookup(t,ip)) return;
    int port=0;
    if (!strcmp(col[6],"alias")) {
        for (char *p=col[3]; *p; p++) {
            if (*p<'0' || *p>'9') return;
            port=port*10+(*p-'0');
            if (port>65535) return;
        }
        if (!port) return;
    } else if (strcmp(col[6],"machine") || col[7]) return;
    route *r=malloc(sizeof(*r));
    if (!r) return;
    *r=(route){t->routes,ip,port,col[5],col[7]};
    t->routes=r;
}

td_tun *td_tun_new(void) { return calloc(1,sizeof(td_tun)); }

void td_tun_config(td_tun *t, const char *config, const char *routes, int64_t expires) {
    if (!t) return;
    route *old=t->routes;
    char *table=t->table;
    // Peer list updates can preserve connections. Changes to the account,
    // local identity or transport mode on the first line invalidate them.
    size_t header=config ? strcspn(config,"\n") : 0;
    int invalidate=t->expires<=time(NULL) || !t->config || !header ||
        strcspn(t->config,"\n")!=header || memcmp(config,t->config,header);
    if (t->config) {
        volatile char *secret=t->config;
        while (*secret) *secret++=0;
        free(t->config);
    }
    t->config=NULL;
    t->table=NULL;
    t->routes=NULL;
    t->expires=expires;
    if (header && routes && expires>time(NULL)) {
        t->config=strdup(config);
        t->table=strdup(routes);
        if (t->config && t->table) {
            char *state=NULL;
            for (char *s=strtok_r(t->table,"\r\n",&state);s;s=strtok_r(NULL,"\r\n",&state))
                parse_route(t,s);
        }
    }
    for (int i=0;i<LIMIT;i++) {
        flow *f=t->slots[i];
        if (!f) continue;
        route *r=lookup(t,f->key.server);
        const char *h1=r ? (r->host ? r->host : "") : "";
        const char *h2=f->target->host ? f->target->host : "";
        if (invalidate || !r || r->port!=f->target->port || strcmp(r->card,f->target->card) || strcmp(h1,h2))
            drop(t,i,1);
        else f->target=r;
    }
    while (old) { route *next=old->next; free(old); old=next; }
    free(table);
}

void td_tun_free(td_tun *t) {
    td_tun_config(t,NULL,NULL,0);
    free(t);
}

static int open_flow(td_tun *t, int i, tuple key, uint32_t seq, int mss) {
    route *r=lookup(t,key.server);
    if (!r || i<0 || t->expires<=time(NULL)) return 0;
    flow *f=calloc(1,sizeof(*f));
    if (!f) return 0;
    int fd=r->host ? td_connect_target(t->config,r->card,r->host,r->port ? r->port : key.dst,t->expires)
                   : td_connect(t->config,r->card,r->port ? r->port : key.dst,t->expires);
    if (fd<0) { free(f); return 0; }
    int flags=fcntl(fd,F_GETFL);
#ifdef SO_NOSIGPIPE
    int one=1;
    if (setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&one,sizeof(one))<0) flags=-1;
#endif
    if (flags<0 || fcntl(fd,F_SETFL,flags|O_NONBLOCK)<0) {
        close(fd);
        free(f);
        return 0;
    }
    f->key=key;
    f->target=r;
    f->fd=fd;
    f->mss=mss;
    f->next=seq+1;
    f->base=arc4random();
    f->last=millis();
    t->slots[i]=f;
    return 1;
}

static void acknowledge(flow *f, uint32_t ack, int64_t now) {
    uint32_t n=ack-f->base;
    if (!n) return;
    f->base=ack;
    f->retries=0;
    f->timer=now+RTO;
    if (!f->established) { f->established=1; return; }
    if (n>(uint32_t)f->sent) { f->fin_acked=1; f->fin_sent=0; n--; }
    f->sent-=n;
    f->buffered-=n;
    memmove(f->down,f->down+n,f->buffered);
}

void td_tun_input(td_tun *t, const uint8_t *p, int len) {
    if (!t || !p || len<40 || p[0]>>4!=4 || p[9]!=6 || (get16(p+6)&0x3fff)) return;
    int ip=(p[0]&15)*4, total=get16(p+2);
    if (ip<20 || total>len || total<ip+20 || checksum(p,ip,0)) return;
    const uint8_t *tcp=p+ip;
    int head=(tcp[12]>>4)*4, n=total-ip-head, flags=tcp[13];
    tuple k={get32(p+12),get32(p+16),get16(tcp),get16(tcp+2)};
    if (head<20 || n<0 || !k.dst || !k.src || checksum(tcp,total-ip,pseudo(k,total-ip))) return;
    uint32_t seq=get32(tcp+4), ack=get32(tcp+8);
    int empty=-1,i;
    flow *f=NULL;
    for (i=0;i<LIMIT;i++) {
        flow *s=t->slots[i];
        if (!s) { empty=i; continue; }
        if (s->key.client==k.client && s->key.server==k.server &&
            s->key.src==k.src && s->key.dst==k.dst) { f=s; break; }
    }
    if (flags&RST) {
        if (f && seq==f->next) drop(t,i,0);
        return;
    }
    if (!f) {
        if ((k.server>>16)!=0xc612) return;
        if ((flags&(SYN|ACK|FIN))==SYN) {
            int mss=536;
            for (int j=20;j<head && tcp[j];) {
                if (tcp[j]==1) { j++; continue; }
                if (j+1>=head || tcp[j+1]<2 || j+tcp[j+1]>head) return;
                if (tcp[j]==2 && tcp[j+1]==4) {
                    mss=get16(tcp+j+2);
                    if (!mss) return;
                    if (mss>MSS) mss=MSS;
                }
                j+=tcp[j+1];
            }
            if (open_flow(t,empty,k,seq,mss)) return;
        }
        if (flags&ACK) reset(t,k,ack,0,0);
        else reset(t,k,0,seq+n+!!(flags&SYN)+!!(flags&FIN),ACK);
        return;
    }
    if (t->expires<=time(NULL)) { drop(t,i,1); return; }
    if (flags&SYN) {
        if (!f->established && seq+1==f->next && f->timer) f->timer=millis();
        else f->pending_ack=1;
        return;
    }
    if (!(flags&ACK)) return;
    if (!f->established && (!f->timer || ack!=f->base+1 || seq!=f->next)) return;
    int32_t offset=(int32_t)(seq-f->next);
    uint32_t outstanding=f->sent+f->fin_sent+!f->established;
    if (offset>0 || offset < -n || ack-f->base>outstanding) {
        f->pending_ack=1;
        return;
    }
    int64_t now=millis();
    f->last=now;
    acknowledge(f,ack,now);
    f->window=get16(tcp+14);
    if (n || (flags&FIN)) f->pending_ack=1;
    if (f->client_fin) return;
    n+=offset;
    int take=n>WINDOW-f->queued ? WINDOW-f->queued : n;
    memcpy(f->up+f->queued,tcp+head-offset,take);
    f->queued+=take;
    f->next+=take;
    if ((flags&FIN) && take==n) { f->client_fin=1; f->next++; }
}

static int transient(void) { return errno==EAGAIN || errno==EWOULDBLOCK || errno==EINTR; }

static int pump(flow *f) {
    if (f->queued) {
        int flags=0;
#ifdef MSG_NOSIGNAL
        flags=MSG_NOSIGNAL;
#endif
        int n=(int)send(f->fd,f->up,f->queued,flags);
        if (n<0 && !transient()) return -1;
        if (n>0) {
            f->queued-=n;
            memmove(f->up,f->up+n,f->queued);
            f->pending_ack=1;
        }
    }
    if (f->client_fin && !f->queued && !f->shutdown_sent) {
        if (shutdown(f->fd,SHUT_WR)<0 && errno!=ENOTCONN) return -1;
        f->shutdown_sent=1;
    }
    if (!f->eof && f->buffered<WINDOW) {
        int n=(int)recv(f->fd,f->down+f->buffered,WINDOW-f->buffered,0);
        if (n<0 && !transient()) return -1;
        if (!n) f->eof=1;
        if (n>0) f->buffered+=n;
    }
    return 0;
}

static int output(flow *f, uint8_t *p, int cap, int64_t now) {
    int flags=ACK, off=f->sent, n=0;
    int inflight=f->sent+f->fin_sent;
    int retry=(!f->established || inflight) && now>=f->timer;
    uint32_t seq=f->base+inflight;
    if (!f->established) {
        if (!retry || cap<44) return 0;
        flags|=SYN;
    } else if (retry) {
        off=0;
        seq=f->base;
        n=f->sent;
        if (!n) flags|=FIN;
    } else if (f->window>inflight && !f->fin_sent && !f->fin_acked) {
        n=f->buffered-off;
        if (n>f->window-inflight) n=f->window-inflight;
        if (!n && f->eof && off==f->buffered) flags|=FIN;
    } else if (!f->window && !inflight && !f->fin_acked && (f->buffered || f->eof) && now>=f->probe) {
        seq--; // force a window update if the reopening ACK was lost
        f->probe=now+1000;
        f->pending_ack=1;
    }
    if (n && cap==40) return 0;
    if (n>f->mss) n=f->mss;
    if (n>cap-40) n=cap-40;
    if (n) flags|=PUSH;
    if (flags==ACK && !f->pending_ack) return 0;
    if (retry) {
        if (f->retries>=10) return -1;
        f->timer=now+(RTO << (f->retries<4 ? f->retries : 4));
        f->retries++;
    } else if (n || (flags&FIN)) {
        if (!inflight) f->timer=now+RTO;
        f->sent+=n;
        if (flags&FIN) f->fin_sent=1;
    }
    f->pending_ack=0;
    return packet(p,f->key,seq,f->next,flags,WINDOW-f->queued,f->down+off,n);
}

static int stale(td_tun *t, flow *f, int64_t now) {
    return t->expires<=time(NULL) || now-f->last > (!f->established ? 30000 :
        (f->client_fin || f->fin_acked) ? 120000 : 1800000);
}

int td_tun_read(td_tun *t, uint8_t *p, int cap) {
    if (!t || !p || cap<40) return 0;
    int64_t now=millis();
    for (int step=0;step<LIMIT && !t->resets;step++) {
        int i=t->cursor;
        t->cursor=(i+1)%LIMIT;
        flow *f=t->slots[i];
        if (!f) continue;
        if (stale(t,f,now) || (f->established && pump(f)<0)) { drop(t,i,1); break; }
        int n=output(f,p,cap,now);
        if (n<0) { drop(t,i,1); break; }
        if (f->fin_acked && f->shutdown_sent) drop(t,i,0);
        if (n) return n;
    }
    if (!t->resets) return 0;
    memcpy(p,t->reset[--t->resets],40);
    return 40;
}

int td_tun_count(td_tun *t) {
    if (!t) return 0;
    int count=0;
    int64_t now=millis();
    for (int i=0;i<LIMIT;i++) {
        if (!t->slots[i]) continue;
        if (stale(t,t->slots[i],now)) drop(t,i,1);
        else count++;
    }
    return count;
}
