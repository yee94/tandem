#ifndef _WIN32
#define _DEFAULT_SOURCE
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#else
#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#endif
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// Blood's local_addrs returns IPv4. Expose only active global/ULA addresses,
// in network byte order, leaving selection and binding to the caller.
static void append_ip(uint8_t *out, uint64_t capacity, uint64_t *used, const struct sockaddr *sa) {
    if (!sa || sa->sa_family != AF_INET6 || capacity - *used < 16) return;
    const uint8_t *p = (const uint8_t *)&((const struct sockaddr_in6 *)sa)->sin6_addr;
    if ((p[0] & 0xe0) != 0x20 && (p[0] & 0xfe) != 0xfc) return;
    for (uint64_t i = 0; i < *used; i += 16) if (!memcmp(out + i, p, 16)) return;
    memcpy(out + *used, p, 16);
    *used += 16;
}

uint64_t tandem_ipv6(uint8_t *out, uint64_t capacity) {
    uint64_t used = 0;
#ifdef _WIN32
    ULONG size = 0;
    if (GetAdaptersAddresses(AF_INET6, 0, NULL, NULL, &size) != ERROR_BUFFER_OVERFLOW) return 0;
    IP_ADAPTER_ADDRESSES *list = malloc(size);
    if (!list) return 0;
    if (GetAdaptersAddresses(AF_INET6, 0, NULL, list, &size) == NO_ERROR) {
        for (IP_ADAPTER_ADDRESSES *a = list; a; a = a->Next) {
            if (a->OperStatus != IfOperStatusUp) continue;
            for (IP_ADAPTER_UNICAST_ADDRESS *u = a->FirstUnicastAddress; u; u = u->Next)
                if (u->DadState == IpDadStatePreferred) append_ip(out, capacity, &used, u->Address.lpSockaddr);
        }
    }
    free(list);
#else
    struct ifaddrs *list = NULL;
    if (getifaddrs(&list)) return 0;
    for (struct ifaddrs *a = list; a; a = a->ifa_next)
        if (a->ifa_flags & IFF_UP) append_ip(out, capacity, &used, a->ifa_addr);
    freeifaddrs(list);
#endif
    return used;
}
