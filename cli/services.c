#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>

// Only the installer grants SetValue on the request key. The policy task owns the reply.
#define POLICY L"SOFTWARE\\Tandem\\Network"
int32_t td_windows_policy(const uint8_t *names,size_t len,int32_t op) {
    HKEY request;
    if (RegOpenKeyExW(HKEY_LOCAL_MACHINE,POLICY L"\\Request",0,KEY_SET_VALUE,&request)!=ERROR_SUCCESS) return 0;
    if (op<=0) {
        if (op<0) RegDeleteValueW(request,L"Names");
        RegCloseKey(request);
        return 1;
    }
    int32_t status=0;
    if (len>0 && len<=512*254) {
        DWORD size=(DWORD)len+4, actual=size;
        uint8_t *message=malloc(size*2);
        if (message) {
            DWORD pid=GetCurrentProcessId();
            memcpy(message,&pid,4); memcpy(message+4,names,len);
            if (RegSetValueExW(request,L"Names",0,REG_BINARY,message,size)==ERROR_SUCCESS) {
                status=3;
                FILETIME now;
                uint64_t last=0,current;
                DWORD bytes=sizeof(last);
                GetSystemTimeAsFileTime(&now);
                memcpy(&current,&now,sizeof(current));
                if (RegGetValueW(HKEY_LOCAL_MACHINE,POLICY,L"Heartbeat",RRF_RT_REG_QWORD,NULL,&last,&bytes)==ERROR_SUCCESS &&
                    current>=last && current-last<100000000ULL &&
                    RegGetValueW(HKEY_LOCAL_MACHINE,POLICY,L"Applied",RRF_RT_REG_BINARY,NULL,message+size,&actual)==ERROR_SUCCESS &&
                    actual==size && !memcmp(message,message+size,size)) status=1;
            }
            free(message);
        }
    }
    RegCloseKey(request);
    return status;
}

// Read local listening sockets only. No connect probes, process names or addresses leave the host.
uint64_t tandem_service_ports(uint8_t *out, size_t capacity) {
    uint8_t active[65536]={0};
    ULONG size=0;
    if (GetTcpTable(NULL,&size,FALSE)!=ERROR_INSUFFICIENT_BUFFER) return 0;
    MIB_TCPTABLE *table=malloc(size);
    if (!table) return 0;
    if (GetTcpTable(table,&size,FALSE)==NO_ERROR) for (DWORD i=0;i<table->dwNumEntries;i++) {
        MIB_TCPROW row=table->table[i];
        if (row.dwState==MIB_TCP_STATE_LISTEN && (!row.dwLocalAddr || ntohl(row.dwLocalAddr)==INADDR_LOOPBACK)) active[ntohs((uint16_t)row.dwLocalPort)]=1;
    }
    free(table);
    // Dual-stack listeners such as Node's default :: also accept 127.0.0.1.
    size=0;
    if (GetTcp6Table(NULL,&size,FALSE)==ERROR_INSUFFICIENT_BUFFER) {
        MIB_TCP6TABLE *v6=malloc(size);
        if (v6 && GetTcp6Table(v6,&size,FALSE)==NO_ERROR) for (DWORD i=0;i<v6->dwNumEntries;i++) {
            const MIB_TCP6ROW *row=&v6->table[i];
            if (row->State==MIB_TCP_STATE_LISTEN && IN6_IS_ADDR_UNSPECIFIED(&row->LocalAddr)) active[ntohs((uint16_t)row->dwLocalPort)]=1;
        }
        free(v6);
    }
    size_t nbytes=0;
    for (unsigned i=1;i<=65535 && nbytes+2<=capacity;i++) {
        if (!active[i] || i==17890) continue;
        out[nbytes++]=(uint8_t)i;
        out[nbytes++]=(uint8_t)(i>>8);
    }
    return nbytes;
}
