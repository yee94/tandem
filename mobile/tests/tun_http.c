// From repo root: cc -std=gnu11 -Wall -Wextra -Werror mobile/native/td_tun.c mobile/tests/tun_http.c -o /tmp/tun_http && /tmp/tun_http
#include "../native/td_mobile.h"
#include <arpa/inet.h>
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

static struct sockaddr_in server;
static int listener, calls, port;
static td_tun *tun;
static int64_t lease;
static uint32_t seq, ack;
static uint16_t dest, window;
static uint8_t reply[1500];

// Only the encrypted peer transport is substituted. The HTTP endpoint is TCP.
int td_connect(const char *config, const char *card, int target, int64_t expires) {
    assert(strcmp(config,"config")==0 && strcmp(card,"peer")==0);
    assert(target==port && expires==lease);
    int fd=socket(AF_INET,SOCK_STREAM,0);
    assert(fd>=0 && connect(fd,(struct sockaddr *)&server,sizeof(server))==0);
    calls++;
    return fd;
}

int td_connect_target(const char *config, const char *card, const char *host, int target, int64_t expires) {
    (void)host;
    return td_connect(config, card, target, expires);
}

static void write16(uint8_t *p, uint16_t value) {
    value=htons(value);
    memcpy(p,&value,2);
}
static void write32(uint8_t *p, uint32_t value) {
    value=htonl(value);
    memcpy(p,&value,4);
}
static uint32_t read32(const uint8_t *p) {
    uint32_t value;
    memcpy(&value,p,4);
    return ntohl(value);
}
static uint16_t sum(const uint8_t *p, int len) {
    uint32_t s=0;
    for (int i=0;i<len;i++) s+=i%2 ? p[i] : p[i]*256;
    while (s>65535) s=(s&65535)+(s>>16);
    return (uint16_t)~s;
}
static uint16_t tcp_sum(const uint8_t *p, int len) {
    uint8_t buf[1500];
    memcpy(buf,p+12,8);
    write16(buf+8,6);
    write16(buf+10,len-20);
    memcpy(buf+12,p+20,len-20);
    return sum(buf,len-8);
}

static void inject(int flags, const char *data, int n) {
    uint8_t p[1500]={0x45};
    int head=(flags&2) ? 44 : 40;
    write16(p+2,head+n);
    p[8]=64;
    p[9]=6;
    write32(p+12,0xc6120002);
    write32(p+16,0xc6120101);
    write16(p+10,sum(p,20));
    write16(p+20,51000);
    write16(p+22,dest);
    write32(p+24,seq);
    write32(p+28,ack);
    p[32]=(head-20)*4;
    p[33]=flags;
    write16(p+34,window);
    if (flags&2) { p[40]=2; p[41]=4; write16(p+42,997); }
    if (n) memcpy(p+head,data,n);
    write16(p+36,tcp_sum(p,head+n));
    td_tun_input(tun,p,head+n);
}

static int receive(void) {
    for (int i=0;i<2000;i++) {
        int len=td_tun_read(tun,reply,sizeof(reply));
        if (len) {
            assert(len>=40 && len<=1037 && sum(reply,20)==0 && tcp_sum(reply,len)==0);
            assert(read32(reply+12)==0xc6120101 && read32(reply+16)==0xc6120002);
            assert(read32(reply+20)==((uint32_t)dest<<16)+51000);
            assert(read32(reply+28)==seq);
            return len-20-(reply[32]>>4)*4;
        }
        usleep(1000);
    }
    assert(0 && "timeout waiting for TUN reply");
    return 0;
}

static void rejected(int dst) {
    int before=calls;
    dest=dst;
    inject(2,NULL,0);
    seq++;
    assert(receive()==0 && (reply[33]&4) && calls==before && !td_tun_count(tun));
}

static int handshake(void) {
    int before=calls;
    seq=0xfffffff0;
    ack=0;
    window=8192;
    inject(2,NULL,0);
    seq++;
    assert(receive()==0 && reply[33]==18);
    ack=read32(reply+24)+1;
    assert(receive()==0 && reply[33]==18 && read32(reply+24)==ack-1);
    assert(calls==before+1 && td_tun_count(tun)==1);
    inject(16,NULL,0);
    int fd=accept(listener,NULL,NULL);
    assert(fd>=0);
    return fd;
}

static void http(int fd) {
    const char request[]="GET /test HTTP/1.1\r\nHost: test.tandem\r\nConnection: close\r\n\r\n";
    int size=sizeof(request)-1;
    seq+=7;
    inject(24,request+7,size-7);
    seq-=7;
    assert(receive()==0 && reply[33]==16);
    inject(24,request,11);
    inject(24,request,11);
    seq+=11;
    assert(receive()==0);
    seq-=4;
    window=0;
    inject(25,request+7,size-7);
    seq+=size-7+1;
    assert(receive()==0);
    char got[128];
    assert(recv(fd,got,size,MSG_WAITALL)==size && !memcmp(got,request,size));
    assert(recv(fd,got,1,0)==0);

    static uint8_t body[71000];
    int total=snprintf((char *)body,sizeof(body),"HTTP/1.1 200 OK\r\nContent-Length: 70000\r\n\r\n");
    for (int i=0;i<70000;i++) body[total++]=(uint8_t)i;
    for (int i=0;i<total;) {
        int written=(int)send(fd,body+i,total-i,0);
        assert(written>0);
        i+=written;
    }
    close(fd);
    assert(receive()==0 && read32(reply+24)==ack-1);
    window=73;
    inject(16,NULL,0);
    assert(receive()==73 && read32(reply+24)==ack && !memcmp(reply+40,body,73));
    assert(receive()==73 && read32(reply+24)==ack && !memcmp(reply+40,body,73));
    window=4096;
    ack+=73;
    inject(16,NULL,0);
    for (int i=73;i<total;) {
        int n=receive();
        assert(n>0 && i+n<=total && read32(reply+24)==ack && !memcmp(reply+40,body+i,n));
        i+=n;
        ack+=n;
        inject(16,NULL,0);
    }
    assert(receive()==0 && reply[33]==17 && read32(reply+24)==ack);
    assert(receive()==0 && reply[33]==17 && read32(reply+24)==ack);
    ack++;
    inject(16,NULL,0);
    assert(!td_tun_read(tun,reply,sizeof(reply)) && !td_tun_count(tun));
}

int main(void) {
    alarm(15);
    listener=socket(AF_INET,SOCK_STREAM,0);
    server.sin_family=AF_INET;
    server.sin_addr.s_addr=htonl(INADDR_LOOPBACK);
    socklen_t len=sizeof(server);
    assert(bind(listener,(struct sockaddr *)&server,len)==0 && listen(listener,4)==0);
    assert(getsockname(listener,(struct sockaddr *)&server,&len)==0);
    port=ntohs(server.sin_port);
    tun=td_tun_new();
    assert(tun);
    char routes[256];
    snprintf(routes,sizeof(routes),"test.tandem\t198.18.1.1\tmac\t%d\tlan\tpeer\talias\r\n",port);
    lease=time(NULL)+60;
    td_tun_config(tun,"config",routes,lease);
    rejected(443);
    rejected(8080);
    dest=80;
    int fd=handshake();
    td_tun_config(tun,"config",routes,++lease);
    http(fd);
    const char *machine="mac.tandem\t198.18.1.1\tmac\t80\tlan\tpeer\tmachine";
    td_tun_config(tun,"config",machine,lease);
    rejected(443);
    dest=port;
    fd=handshake();
    inject(4,NULL,0);
    assert(!td_tun_count(tun));
    close(fd);
    fd=handshake();
    td_tun_config(tun,"config","",lease);
    assert(!td_tun_count(tun) && receive()==0 && (reply[33]&4));
    close(fd);
    lease=time(NULL)+2;
    td_tun_config(tun,"config",machine,lease);
    fd=handshake();
    while (time(NULL)<lease) usleep(10000);
    assert(receive()==0 && (reply[33]&4) && !td_tun_count(tun));
    close(fd);
    inject(2,NULL,0);
    assert(calls==4 && !td_tun_count(tun));
    td_tun_free(tun);
    close(listener);
    puts("TUN TCP HTTP round trip OK");
}
