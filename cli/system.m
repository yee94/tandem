#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <SystemConfiguration/SystemConfiguration.h>
#include <arpa/inet.h>
#include <fcntl.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <signal.h>
#include <sys/ioctl.h>
#include <sys/un.h>
#include <unistd.h>
#include "proxy_exceptions.h"

static volatile sig_atomic_t stopping;
static void stop(int signo) { (void)signo; stopping=1; }
int32_t td_stopping(void) { return stopping; }

int32_t td_setup(uint32_t uid) {
    signal(SIGTERM,stop); signal(SIGINT,stop); signal(SIGPIPE,SIG_IGN);
    return chown("/var/run/dev.yee94.tandem.sock",uid,-1)==0;
}

int32_t td_trusted(int fd, uint32_t owner) {
    @autoreleasepool {
        uid_t uid; gid_t gid; audit_token_t audit;
        socklen_t len=sizeof(audit);
        if (getpeereid(fd,&uid,&gid) || uid!=owner || getsockopt(fd,SOL_LOCAL,LOCAL_PEERTOKEN,&audit,&len) || len!=sizeof(audit)) return 0;
        NSDictionary *attrs=@{(__bridge id)kSecGuestAttributeAudit:[NSData dataWithBytes:&audit length:len]};
        SecCodeRef code=NULL; SecRequirementRef req=NULL;
        if (SecCodeCopyGuestWithAttributes(NULL,(__bridge CFDictionaryRef)attrs,0,&code)) return 0;
        BOOL valid=!SecRequirementCreateWithString(CFSTR("anchor apple generic and certificate leaf[subject.OU] = \"6W97S9B7CZ\" and identifier \"dev.yee94.tandem.cli\""),0,&req) && !SecCodeCheckValidity(code,0,req);
        if (req) CFRelease(req);
        CFRelease(code);
        return valid;
    }
}

int32_t td_dns(const uint8_t *bytes, size_t len, uint16_t port) {
    static SCDynamicStoreRef store;
    @autoreleasepool {
        if (store) { CFRelease(store); store=NULL; }
        if (!len) return 1;
        NSString *names=[[NSString alloc] initWithBytes:bytes length:len encoding:NSASCIIStringEncoding];
        if (!names) return 0;
        NSDictionary *config=@{@"SupplementalMatchDomains":[names componentsSeparatedByString:@"\n"], @"SupplementalMatchDomainsNoSearch":@1,
            @"ServerAddresses":@[@"127.0.0.1"], @"ServerPort":@(port)};
#if !__has_feature(objc_arc)
        [names release];
#endif
        store=SCDynamicStoreCreate(NULL,CFSTR("Tandem"),NULL,NULL);
        return store && SCDynamicStoreAddTemporaryValue(store,CFSTR("State:/Network/Service/dev.yee94.tandem/DNS"),(__bridge CFDictionaryRef)config);
    }
}

int32_t td_loopback(uint32_t ip, int32_t add) {
    if ((ip>>16)!=0x7f53) return 0;
    if (add) {
        struct ifaddrs *all=NULL;
        if (getifaddrs(&all)) return 0;
        BOOL conflict=NO;
        for (struct ifaddrs *p=all;p;p=p->ifa_next) {
            if (p->ifa_addr && p->ifa_addr->sa_family==AF_INET && ((struct sockaddr_in *)p->ifa_addr)->sin_addr.s_addr==htonl(ip)) conflict=YES;
        }
        freeifaddrs(all);
        if (conflict) return 0;
    }
    int fd=socket(AF_INET,SOCK_DGRAM,0);
    if (fd<0) return 0;
    struct ifaliasreq req={.ifra_name="lo0"};
    struct sockaddr_in addr={.sin_len=sizeof(addr),.sin_family=AF_INET,.sin_addr.s_addr=htonl(ip)};
    memcpy(&req.ifra_addr,&addr,sizeof(addr));
    addr.sin_addr.s_addr=INADDR_BROADCAST;
    memcpy(&req.ifra_mask,&addr,sizeof(addr));
    int result=ioctl(fd,add?SIOCAIFADDR:SIOCDIFADDR,&req);
    close(fd);
    return result==0;
}

#include "rights.h"
