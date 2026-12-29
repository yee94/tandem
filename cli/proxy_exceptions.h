// Shared by the unprivileged status check and the system resolver helper.
// Only local manual proxies are eligible. Never change PAC or upstream policy.
static BOOL td_local_proxy(NSDictionary *settings) {
    if ([settings[@"ProxyAutoConfigEnable"] boolValue] || [settings[@"ProxyAutoDiscoveryEnable"] boolValue]) return NO;
    BOOL enabled = NO;
    for (NSString *kind in @[@"HTTP", @"HTTPS", @"SOCKS", @"FTP", @"Gopher", @"RTSP"]) {
        if (![settings[[kind stringByAppendingString:@"Enable"]] boolValue]) continue;
        NSString *host = settings[[kind stringByAppendingString:@"Proxy"]];
        if (![host isKindOfClass:NSString.class] || ![@[@"127.0.0.1", @"localhost", @"::1", @"[::1]"] containsObject:host.lowercaseString]) return NO;
        enabled = YES;
    }
    return enabled;
}

static NSSet *td_patterns(NSArray *exceptions) {
    NSMutableSet *patterns = [NSMutableSet set];
    for (NSString *pattern in exceptions) {
        if ([pattern isKindOfClass:NSString.class]) [patterns addObject:pattern.lowercaseString];
    }
    return patterns;
}

static BOOL td_covered(NSSet *patterns, NSString *name) {
    if ([patterns containsObject:name] || [patterns containsObject:@"*"]) return YES;
    for (NSUInteger i=0; i<name.length; i++) {
        if ([name characterAtIndex:i]=='.' && [patterns containsObject:[@"*" stringByAppendingString:[name substringFromIndex:i]]]) return YES;
    }
    return NO;
}

// Rebase on the current list on every pass, including after a proxy restart.
// A pre-existing exact match or wildcard is never claimed by Tandem.
static NSArray *td_merge_exceptions(NSArray *current, NSArray *owned, NSArray *names, NSMutableArray *added) {
    NSMutableArray *result = [NSMutableArray array];
    NSMutableSet *previous = [NSMutableSet setWithArray:owned];
    NSSet *desired = [NSSet setWithArray:names];
    for (NSString *entry in current) {
        if ([previous containsObject:entry]) {
            [previous removeObject:entry];
            if (![desired containsObject:entry]) continue;
            [added addObject:entry];
        }
        [result addObject:entry];
    }
    NSSet *patterns = td_patterns(result);
    for (NSString *name in names) {
        if (td_covered(patterns,name)) continue;
        [result addObject:name];
        [added addObject:name];
    }
    return result;
}

static NSArray *td_proxy_names(const uint8_t *bytes, size_t len) {
    if (!len) return @[];
    NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:len freeWhenDone:NO];
    NSString *text = [[NSString alloc] initWithData:data encoding:NSASCIIStringEncoding];
    NSArray *names = [text componentsSeparatedByString:@"\n"];
#if !__has_feature(objc_arc)
    [text release];
#endif
    return names;
}

int32_t td_proxy_conflict(const uint8_t *bytes, size_t len) {
    @autoreleasepool {
        CFDictionaryRef snapshot = SCDynamicStoreCopyProxies(NULL);
        if (!snapshot) return 0;
        NSDictionary *settings = (__bridge NSDictionary *)snapshot;
        BOOL conflict = NO;
        if (td_local_proxy(settings)) {
            NSSet *patterns = td_patterns(settings[@"ExceptionsList"]);
            for (NSString *name in td_proxy_names(bytes,len)) {
                if (!td_covered(patterns,name)) { conflict = YES; break; }
            }
        }
        CFRelease(snapshot);
        return conflict;
    }
}

// Commit the ownership list in the same locked preferences transaction as the
// exceptions. Cleanup after a helper crash can then remove just our entries.
static BOOL td_reconcile_services(SCPreferencesRef prefs, NSArray *names, BOOL *dirty) {
    *dirty = NO;
    CFStringRef key = CFSTR("dev.yee94.tandem.proxy-exceptions");
    NSDictionary *owned = (__bridge NSDictionary *)SCPreferencesGetValue(prefs,key) ?: @{};
    if (![owned isKindOfClass:NSDictionary.class]) return NO;
    if (!names.count && !owned.count) return YES;
    NSMutableDictionary *next = [NSMutableDictionary dictionary];
    SCNetworkSetRef set = SCNetworkSetCopyCurrent(prefs);
    if (!set) return NO;
    CFArrayRef current = SCNetworkSetCopyServices(set);
    CFRelease(set);
    if (!current) return NO;
    NSMutableSet *serviceIDs = [NSMutableSet set];
    for (id service in (__bridge NSArray *)current) {
        [serviceIDs addObject:(__bridge NSString *)SCNetworkServiceGetServiceID((__bridge SCNetworkServiceRef)service)];
    }
    CFRelease(current);
    CFArrayRef all = SCNetworkServiceCopyAll(prefs);
    if (!all) return NO;
    BOOL ok = YES, changed = NO;
    for (id item in (__bridge NSArray *)all) {
        SCNetworkServiceRef service = (__bridge SCNetworkServiceRef)item;
        NSString *sid = (__bridge NSString *)SCNetworkServiceGetServiceID(service);
        NSArray *previous = owned[sid] ?: @[];
        if (![previous isKindOfClass:NSArray.class]) { ok = NO; break; }
        BOOL active = names.count && SCNetworkServiceGetEnabled(service) && [serviceIDs containsObject:sid];
        if (!active && !previous.count) continue;
        SCNetworkProtocolRef protocol = SCNetworkServiceCopyProtocol(service,kSCNetworkProtocolTypeProxies);
        if (!protocol) continue;
        NSDictionary *config = (__bridge NSDictionary *)SCNetworkProtocolGetConfiguration(protocol);
        NSArray *before = config[@"ExceptionsList"] ?: @[];
        if (![before isKindOfClass:NSArray.class]) { CFRelease(protocol); ok = NO; break; }
        BOOL eligible = active && SCNetworkProtocolGetEnabled(protocol) && td_local_proxy(config);
        NSMutableArray *added = [NSMutableArray array];
        NSArray *after = td_merge_exceptions(before,previous,eligible ? names : @[],added);
        if (added.count) next[sid] = added;
        if (![before isEqual:after]) {
            NSMutableDictionary *updated = [NSMutableDictionary dictionaryWithDictionary:config];
            if (after.count) updated[@"ExceptionsList"] = after;
            else [updated removeObjectForKey:@"ExceptionsList"];
            ok = SCNetworkProtocolSetConfiguration(protocol,(__bridge CFDictionaryRef)updated);
            changed = YES;
        }
        CFRelease(protocol);
        if (!ok) break;
    }
    CFRelease(all);
    if (!ok) return NO;
    if (![owned isEqual:next]) {
        if (next.count ? !SCPreferencesSetValue(prefs,key,(__bridge CFDictionaryRef)next) : !SCPreferencesRemoveValue(prefs,key)) return NO;
        changed = YES;
    }
    *dirty = changed;
    return YES;
}

int32_t td_proxy_sync(const uint8_t *bytes, size_t len) {
    static BOOL needsApply;
    static unsigned writes;
    static NSTimeInterval windowStart;
    static NSArray *lastNames;
    @autoreleasepool {
        if (geteuid()!=0) return 0;
        NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
        NSArray *names = td_proxy_names(bytes,len);
        // Limit rewrites by competing controllers, never a change of DNS scope.
        if (![lastNames isEqual:names] || now-windowStart >= 60) {
#if !__has_feature(objc_arc)
            [lastNames release];
#endif
            lastNames = [names copy];
            writes=0; windowStart=now;
        }
        if (len && writes>=5 && !needsApply) return 0;
        SCPreferencesRef prefs = SCPreferencesCreate(NULL,CFSTR("Tandem"),NULL);
        if (!prefs) return 0;
        BOOL ok = SCPreferencesLock(prefs,false);
        if (ok) {
            BOOL dirty = NO;
            ok = td_reconcile_services(prefs,names,&dirty);
            if (ok && dirty) {
                ok = SCPreferencesCommitChanges(prefs);
                if (ok) {
                    needsApply = YES;
                    if (len) writes++;
                }
            }
            if (ok && needsApply) {
                ok = SCPreferencesApplyChanges(prefs);
                needsApply = !ok;
            }
            SCPreferencesUnlock(prefs);
        }
        CFRelease(prefs);
        return ok;
    }
}
