// Exercise real SystemConfiguration objects against a private, disposable store.
// No commits, apply calls, network requests or administrator access.
#import <Foundation/Foundation.h>
#import <CFNetwork/CFNetwork.h>
#import <SystemConfiguration/SystemConfiguration.h>
#include <assert.h>
#include <unistd.h>
#include "../cli/proxy_exceptions.h"

static void checkRoute(SCNetworkProtocolRef protocol, NSString *host, NSString *expected) {
    NSURL *url=[NSURL URLWithString:[@"http://" stringByAppendingString:host]];
    NSArray *routes=CFBridgingRelease(CFNetworkCopyProxiesForURL((__bridge CFURLRef)url,SCNetworkProtocolGetConfiguration(protocol)));
    assert([routes.firstObject[(__bridge NSString *)kCFProxyTypeKey] isEqual:expected]);
}

static void verify(SCPreferencesRef prefs, SCNetworkProtocolRef protocol, NSArray *names, NSArray *expected, BOOL change) {
    BOOL dirty = NO;
    assert(td_reconcile_services(prefs,names,&dirty));
    assert(change == dirty);
    NSDictionary *config = (__bridge NSDictionary *)SCNetworkProtocolGetConfiguration(protocol);
    assert([config[@"ExceptionsList"] isEqual:expected]);
    assert([config[@"HTTPPort"] intValue]==7890 && [config[@"HTTPProxy"] isEqual:@"127.0.0.1"]);
}

int main(void) {
    @autoreleasepool {
        NSDictionary *local = @{@"HTTPEnable":@1,@"HTTPProxy":@"127.0.0.1",@"HTTPPort":@7890,@"ExceptionsList":@[@"*.local",@"127.*",@"mine.tandem"]};
        if (getenv("TANDEM_TEST_LOCAL_PROXY")) {
            NSMutableDictionary *copy=[CFBridgingRelease(SCDynamicStoreCopyProxies(NULL)) mutableCopy];
            NSMutableArray *exceptions=[copy[@"ExceptionsList"] mutableCopy];
            [exceptions removeObject:@"*.tandem"];
            [exceptions addObject:@"mine.tandem"];
            copy[@"ExceptionsList"]=exceptions;
            local=copy;
        }
        assert(td_local_proxy(local));
        NSMutableDictionary *mixed = [local mutableCopy];
        mixed[@"ProxyAutoConfigEnable"]=@1;
        assert(!td_local_proxy(mixed));
        mixed[@"ProxyAutoConfigEnable"]=@0;
        mixed[@"HTTPSEnable"]=@1;
        mixed[@"HTTPSProxy"]=@"corp.example";
        assert(!td_local_proxy(mixed));
        assert(!td_local_proxy(@{}));
        assert(td_covered(td_patterns(@[@"*.TANDEM"]),@"magpie1.tandem"));
        assert(!td_covered(td_patterns(@[@"*.tandem"]),@"other.nottandem"));
        NSString *path = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
        NSDictionary *service = @{@"Interface":@{@"Type":@"Ethernet",@"DeviceName":@"en0",@"Hardware":@"Ethernet"},@"Proxies":local};
        NSDictionary *set = @{@"Network":@{@"Service":@{@"test":@{@"__LINK__":@"/NetworkServices/test"}}}};
        NSDictionary *fixture = @{@"CurrentSet":@"/Sets/main",@"Sets":@{@"main":set},@"NetworkServices":@{@"test":service}};
        assert([fixture writeToFile:path atomically:YES]);
        SCPreferencesRef prefs = SCPreferencesCreate(NULL,CFSTR("test"),(__bridge CFStringRef)path);
        assert(prefs);
        SCNetworkServiceRef net = SCNetworkServiceCopy(prefs,CFSTR("test"));
        assert(net);
        SCNetworkProtocolRef protocol = SCNetworkServiceCopyProtocol(net,kSCNetworkProtocolTypeProxies);
        assert(protocol);
        NSArray *names = @[@"mine.tandem",@"magpie1.tandem"];
        NSArray *added = [local[@"ExceptionsList"] arrayByAddingObject:@"magpie1.tandem"];
        checkRoute(protocol,@"magpie1.tandem",(__bridge NSString *)kCFProxyTypeHTTP);
        verify(prefs,protocol,names,added,YES);
        checkRoute(protocol,@"magpie1.tandem",(__bridge NSString *)kCFProxyTypeNone);
        checkRoute(protocol,@"example.org",(__bridge NSString *)kCFProxyTypeHTTP);
        verify(prefs,protocol,names,added,NO);
        assert(SCNetworkProtocolSetConfiguration(protocol,(__bridge CFDictionaryRef)local));
        verify(prefs,protocol,names,added,YES);
        verify(prefs,protocol,@[@"dev.team.test"],[local[@"ExceptionsList"] arrayByAddingObject:@"dev.team.test"],YES);
        checkRoute(protocol,@"dev.team.test",(__bridge NSString *)kCFProxyTypeNone);
        checkRoute(protocol,@"magpie1.tandem",(__bridge NSString *)kCFProxyTypeHTTP);
        verify(prefs,protocol,@[],local[@"ExceptionsList"],YES);
        verify(prefs,protocol,@[],local[@"ExceptionsList"],NO);
        NSMutableDictionary *custom=[local mutableCopy];
        custom[@"ExceptionsList"]=@[@"*.tandem",@"other.test"];
        assert(SCNetworkProtocolSetConfiguration(protocol,(__bridge CFDictionaryRef)custom));
        verify(prefs,protocol,names,custom[@"ExceptionsList"],NO);
        verify(prefs,protocol,@[@"dev.team.test"],[custom[@"ExceptionsList"] arrayByAddingObject:@"dev.team.test"],YES);
        custom[@"ExceptionsList"]=@[@"*.tandem",@"dev.team.test",@"other.test",@"user-added.example"];
        assert(SCNetworkProtocolSetConfiguration(protocol,(__bridge CFDictionaryRef)custom));
        verify(prefs,protocol,@[@"dev.team.test"],custom[@"ExceptionsList"],NO);
        verify(prefs,protocol,@[],(@[@"*.tandem",@"other.test",@"user-added.example"]),YES);
        CFRelease(protocol); CFRelease(net); CFRelease(prefs);
        [NSFileManager.defaultManager removeItemAtPath:path error:nil];
    }
}
