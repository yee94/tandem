// Included by screen.m. All pasteboard access runs on the AppKit thread.
static NSPasteboard *board;
static uint32_t serial, copyID;
static NSInteger requestedRevision, remoteRevision = -1, copyRevision;
static double requestedUntil, copyUntil;
static NSMutableData *incoming;
static uint8_t incomingHeader[11];

static BOOL validPNG(NSData *data) {
    const uint8_t *p = data.bytes;
    if (data.length < 33 || memcmp(p,"\x89PNG\r\n\x1a\n\0\0\0\rIHDR",16)) return NO;
    uint32_t w = OSReadBigInt32(p,16), h = OSReadBigInt32(p,20);
    return w && h && w<=16384 && h<=16384 && w*h<=32000000;
}

static BOOL sendBoard(uint32_t identifier, uint8_t paste) {
    NSData *data = [board dataForType:NSPasteboardTypePNG];
    if (!data && [board availableTypeFromArray:@[NSPasteboardTypeTIFF]]) {
        NSBitmapImageRep *image = [NSBitmapImageRep imageRepWithData:[board dataForType:NSPasteboardTypeTIFF]];
        if (image && image.pixelsWide*image.pixelsHigh<=32000000)
            data = [image representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    }
    BOOL png = data != nil;
    if (!png) data = [[board stringForType:NSPasteboardTypeString] dataUsingEncoding:NSUTF8StringEncoding];
    if (!data.length || data.length > (png ? 8388608 : 65536) || (png && !validPNG(data))) return NO;
    const NSUInteger chunk = 48*1024;
    if (queue.count+(data.length+chunk-1)/chunk > 224) return NO;
    uint8_t header[15] = {21,png,paste};
    OSWriteLittleInt32(header,3,identifier);
    OSWriteLittleInt32(header,7,data.length);
    for (NSUInteger pos=0; pos<data.length; pos+=chunk) {
        OSWriteLittleInt32(header,11,pos);
        NSMutableData *item = [NSMutableData dataWithBytes:header length:sizeof header];
        [item appendBytes:(const uint8_t *)data.bytes+pos length:MIN(chunk,data.length-pos)];
        [queue addObject:item];
    }
    return YES;
}

static void requestBoard(uint8_t key, uint8_t mods) {
    requestedRevision = board.changeCount;
    requestedUntil = CACurrentMediaTime()+10;
    remoteRevision = -1;
    incoming = nil;
    uint8_t msg[7] = {key ? 20 : 22,key,mods};
    OSWriteLittleInt32(msg,key ? 3 : 1,++serial);
    enqueue(msg,key ? 7 : 5);
}

static void pollCopy(void) {
    if (!copyUntil) return;
    if (CACurrentMediaTime() >= copyUntil) { copyUntil = 0; return; }
    if (board.changeCount != copyRevision && sendBoard(copyID,0)) copyUntil = 0;
}

static void receiveBoard(const uint8_t *b, size_t n) {
    if (role == 4 && (OSReadLittleInt32(b,3)!=serial || CACurrentMediaTime()>requestedUntil || board.changeCount!=requestedRevision)) {
        incoming = nil;
        return;
    }
    uint32_t offset = OSReadLittleInt32(b,11);
    if (!offset) {
        incoming = [NSMutableData data];
        memcpy(incomingHeader,b,sizeof incomingHeader);
    }
    if (!incoming || incoming.length!=offset || memcmp(incomingHeader,b,sizeof incomingHeader)) { incoming = nil; return; }
    [incoming appendBytes:b+15 length:n-15];
    if (incoming.length!=OSReadLittleInt32(b,7)) return;
    NSData *data = incoming;
    incoming = nil;
    if (b[1] ? !validPNG(data) : ![[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]) return;
    if (role != 4) copyUntil = 0;
    [board clearContents];
    if (![board setData:data forType:b[1] ? NSPasteboardTypePNG : NSPasteboardTypeString]) return;
    if (role == 4) {
        requestedUntil = 0;
        remoteRevision = board.changeCount;
    } else if (b[2]) {
        tandem_rd_session_inject_key_event(capture,1,9,b[2],0);
        tandem_rd_session_inject_key_event(capture,0,9,b[2],0);
    }
}
