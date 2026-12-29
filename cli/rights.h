// SCM_RIGHTS transfers ownership of the accepted socket to the unprivileged Blood process.
int32_t td_send_fd(int control, int fd, const uint8_t *bytes, size_t size) {
    if (size==256) {
        struct sockaddr_in peer;
        socklen_t len=sizeof(peer);
        if (getpeername(fd,(struct sockaddr *)&peer,&len) || peer.sin_family!=AF_INET || (ntohl(peer.sin_addr.s_addr)>>24)!=127) return 0;
    }
    struct iovec iov={(void *)bytes,size};
    char buf[CMSG_SPACE(sizeof(int))]={0};
    struct msghdr msg={.msg_iov=&iov,.msg_iovlen=1,.msg_control=buf,.msg_controllen=sizeof(buf)};
    struct cmsghdr *c=CMSG_FIRSTHDR(&msg);
    c->cmsg_len=CMSG_LEN(sizeof(int)); c->cmsg_level=SOL_SOCKET; c->cmsg_type=SCM_RIGHTS;
    memcpy(CMSG_DATA(c),&fd,sizeof(fd));
    return sendmsg(control,&msg,MSG_DONTWAIT)==(ssize_t)size;
}

int32_t td_take_fd(int control, uint8_t *bytes, size_t size) {
    struct iovec iov={bytes,size};
    char buf[CMSG_SPACE(sizeof(int))]={0};
    struct msghdr msg={.msg_iov=&iov,.msg_iovlen=1,.msg_control=buf,.msg_controllen=sizeof(buf)};
    int flags=MSG_DONTWAIT;
#ifdef MSG_CMSG_CLOEXEC
    flags|=MSG_CMSG_CLOEXEC;
#endif
    ssize_t n=recvmsg(control,&msg,flags);
    struct cmsghdr *c=CMSG_FIRSTHDR(&msg);
    if (n<=0 || !c || c->cmsg_type!=SCM_RIGHTS || c->cmsg_level!=SOL_SOCKET || c->cmsg_len!=CMSG_LEN(sizeof(int))) return -1;
    int fd; memcpy(&fd,CMSG_DATA(c),sizeof(fd));
    if (n!=(ssize_t)size || fcntl(fd,F_SETFD,FD_CLOEXEC)<0) { close(fd); return -1; }
    return fd;
}
