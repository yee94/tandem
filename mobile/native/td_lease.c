#include "td_mobile.h"
#include <sodium.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

// Recheck only the exact directory already verified by the foreground trust ledger.
// A changed directory requires a full trust-chain check by the app.
int td_lease(const char *config, const char *digest, unsigned char *packet, const char *reply) {
    if (!config || !packet || !digest || strlen(digest)!=64 || sodium_init()<0) return 0;
    char head[1024], *rest=head, *f[8], request[1024], hex[129];
    size_t len=strcspn(config,"\n");
    if (len>=sizeof head) return 0;
    memcpy(head,config,len); head[len]=0;
    for (int i=0;i<8;i++) if (!(f[i]=strsep(&rest,"\t"))) return 0;
    unsigned char seed[32], pin[32], pk[32], sk[64], curve[32], sig[64], hash[32];
    int result=0;
    unsigned char *buf=NULL;
    if (strlen(f[1])!=64 || strlen(f[6])!=64 ||
        sodium_hex2bin(seed,32,f[6],64,NULL,NULL,NULL) || sodium_hex2bin(pin,32,f[1],64,NULL,NULL,NULL) ||
        crypto_sign_seed_keypair(pk,sk,seed)) goto done;
    if (!reply) {
        randombytes_buf(packet,32);
        int n=snprintf(request,sizeof request,"TQ1|%s|%s|inbox:%s|-|%s|%lld",f[1],f[5],f[2],
            sodium_bin2hex(hex,sizeof hex,packet,32),(long long)time(NULL)*1000000000LL);
        if (n<=0 || n+129+48>1024 || crypto_sign_detached(sig,NULL,(unsigned char *)request,n,sk)) goto done;
        request[n++]='|';
        sodium_bin2hex(request+n,sizeof request-n,sig,64);
        n+=128;
        if (crypto_sign_ed25519_pk_to_curve25519(curve,pin) ||
            crypto_box_seal(packet+1024,(unsigned char *)request,n,curve)) goto done;
        memcpy(packet,request,n+1);
        result=n+48;
    } else {
        size_t size=strlen(reply), bytes=0;
        if (size<100 || size>4194304 || !memchr(packet,0,1024)) goto done;
        buf=malloc(size/2+1100);
        if (!buf || sodium_hex2bin(buf+4,size/2,reply,size,"\r\n",&bytes,NULL) || bytes<=48 ||
            crypto_sign_ed25519_pk_to_curve25519(curve,pk) || crypto_sign_ed25519_sk_to_curve25519(seed,sk) ||
            crypto_box_seal_open(buf+4,buf+4,bytes,curve,seed)) goto done;
        bytes-=48;
        buf[4+bytes]=0;
        char *account=(char *)buf+4, *ledger=strchr(account,'|');
        if (!ledger || strlen(account)!=bytes || (size_t)(ledger-account)!=strlen(f[2]) || memcmp(account,f[2],strlen(f[2]))) goto done;
        char *end=strchr(++ledger,'|');
        if (!end || strlen(end+1)!=128 || sodium_hex2bin(sig,64,end+1,128,NULL,NULL,NULL)) goto done;
        memcpy(buf,"TA1|",4);
        strcpy(end+1,(char *)packet);
        if (crypto_sign_verify_detached(sig,buf,strlen((char *)buf),pin)) goto done;
        crypto_generichash(hash,32,(unsigned char *)ledger,end-ledger,NULL,0);
        result=!strcmp(digest,sodium_bin2hex(hex,sizeof hex,hash,32));
    }
done:
    free(buf);
    sodium_memzero(sk,sizeof sk);
    sodium_memzero(seed,sizeof seed);
    sodium_memzero(head,sizeof head);
    return result;
}
