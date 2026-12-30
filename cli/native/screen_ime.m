// AppKit owns the marked range, selection and candidate session. The field
// stores only uncommitted text. Confirmed text goes straight to the peer.
@implementation TDMarkedText {
    BOOL cancelling;
}
- (instancetype)initWithFrame:(NSRect)frame {
    self=[super initWithFrame:frame];
    if (self) {
        self.richText=NO;
        self.allowsUndo=NO;
        self.automaticQuoteSubstitutionEnabled=NO;
        self.automaticDashSubstitutionEnabled=NO;
        self.automaticTextReplacementEnabled=NO;
        self.automaticSpellingCorrectionEnabled=NO;
        self.continuousSpellCheckingEnabled=NO;
        self.verticallyResizable=NO;
        self.horizontallyResizable=NO;
        self.textContainer.lineFragmentPadding=0;
        self.textContainerInset=NSMakeSize(5,3);
        self.font=[NSFont systemFontOfSize:15 weight:NSFontWeightMedium];
        self.textColor=NSColor.whiteColor;
        self.insertionPointColor=NSColor.clearColor;
        self.drawsBackground=NO;
        self.wantsLayer=YES;
        self.layer.cornerRadius=5;
        self.layer.masksToBounds=YES;
    }
    return self;
}
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (TDCanvas *)canvas { return (TDCanvas *)self.superview; }
- (void)keyDown:(NSEvent *)e {
    if (!picture.width) return;
    BOOL shortcut=(e.modifierFlags & (NSEventModifierFlagCommand|NSEventModifierFlagControl))!=0;
    unichar ch=e.characters.length ? [e.characters characterAtIndex:0] : 0;
    BOOL control=e.keyCode==49 || ch<32 || ch==127 || (ch>=0xf700 && ch<=0xf8ff);
    if (shortcut || (!self.hasMarkedText && control)) {
        [self.canvas key:e down:YES];
        return;
    }
    [super keyDown:e];
}
- (void)keyUp:(NSEvent *)e { [self.canvas key:e down:NO]; }
- (void)flagsChanged:(NSEvent *)e {
    [super flagsChanged:e];
    [self.canvas flagsChanged:e];
}
- (void)setMarkedText:(id)value selectedRange:(NSRange)selected replacementRange:(NSRange)replacement {
    if (cancelling) return;
    if (!self.hasMarkedText) [self.canvas anchorComposition];
    [super setMarkedText:value selectedRange:selected replacementRange:replacement];
    [self.canvas positionComposition];
}
- (void)clearLocalText {
    // NSTextView may re-enter insertText: with the old spelling on unmark.
    BOOL previous=cancelling;
    cancelling=YES;
    if (self.hasMarkedText) [super insertText:@"" replacementRange:self.markedRange];
    if (self.string.length) [self.textStorage deleteCharactersInRange:NSMakeRange(0,self.string.length)];
    [self setSelectedRange:NSMakeRange(0,0)];
    cancelling=previous;
    [self.canvas positionComposition];
}
- (void)cancelComposition {
    if (cancelling || (!self.hasMarkedText && !self.string.length)) return;
    cancelling=YES;
    [self.inputContext discardMarkedText];
    [self clearLocalText];
    cancelling=NO;
}
- (void)insertText:(id)value replacementRange:(NSRange)replacement {
    if (cancelling || !picture.width || self.window.firstResponder!=self) return;
    NSString *s=[value isKindOfClass:NSAttributedString.class] ? [value string] : value;
    NSData *bytes=[s dataUsingEncoding:NSUTF8StringEncoding];
    [self clearLocalText];
    if (!bytes.length || bytes.length>65536) return;
    NSMutableData *msg=[NSMutableData dataWithBytes:(uint8_t[]){14} length:1];
    [msg appendData:bytes]; enqueue(msg.bytes,msg.length);
}
- (void)cancelOperation:(id)sender { [self cancelComposition]; }
@end

@implementation TDCanvas
- (void)updateCaret:(uint32_t)point height:(uint16_t)height {
    if (!point) {
        if (!hasCaret || CACurrentMediaTime()-caretSeen<=0.45) return;
        hasCaret=NO;
    } else {
        hasCaret=YES;
        caretSeen=CACurrentMediaTime();
        caretHeight=height/65535.0;
        caretAnchor=NSMakePoint((point>>16)/65535.0,(point&65535)/65535.0);
    }
    if (!self.input.hasMarkedText) [self positionComposition];
}
- (void)anchorComposition {
    anchored=hasCaret || hasClick;
    compositionAnchor=hasCaret ? caretAnchor : clickAnchor;
    compositionHeight=hasCaret ? caretHeight : 0;
    if (hasCaret) {
        CGFloat h=NSHeight(AVMakeRectWithAspectRatioInsideRect(picture,self.bounds));
        if (compositionHeight*h<7 || compositionHeight*h>100) compositionHeight=18/MAX(1,h);
        compositionAnchor.y-=compositionHeight/2;
    }
}
- (NSRect)compositionRect {
    if (!self.input.hasMarkedText) [self anchorComposition];
    NSRect r=AVMakeRectWithAspectRatioInsideRect(picture,self.bounds);
    CGFloat w=MIN(MAX(16,ceil(self.input.textStorage.size.width)+16),MAX(1,NSWidth(r)-12));
    CGFloat h=ceil(self.input.font.ascender-self.input.font.descender+self.input.font.leading)+8;
    CGFloat x=anchored ? NSMinX(r)+compositionAnchor.x*NSWidth(r) : NSMidX(r)-w/2;
    CGFloat y=anchored ? NSMaxY(r)-compositionAnchor.y*NSHeight(r) : NSMinY(r)+42;
    return [self backingAlignedRect:NSMakeRect(MAX(NSMinX(r)+6,MIN(x,NSMaxX(r)-w-6)),
        MAX(NSMinY(r),MIN(y-h/2,NSMaxY(r)-h)),w,h) options:NSAlignAllEdgesNearest];
}
- (void)positionComposition {
    if (!picture.width || !self.input) return;
    BOOL visible=self.input.hasMarkedText && self.input.string.length;
    if (!visible) {
        [self anchorComposition];
        CGFloat line=compositionHeight*NSHeight(AVMakeRectWithAspectRatioInsideRect(picture,self.bounds));
        CGFloat size=line>0 ? MIN(24,MAX(13,round(line*0.78))) : 15;
        if (self.input.font.pointSize!=size) self.input.font=[NSFont systemFontOfSize:size weight:NSFontWeightMedium];
    }
    NSRect box=self.compositionRect;
    BOOL moved=!NSEqualRects(self.input.frame,box);
    if (moved) self.input.frame=box;
    self.input.layer.backgroundColor=visible ? [NSColor colorWithWhite:0.13 alpha:0.96].CGColor : nil;
    self.input.insertionPointColor=visible ? NSColor.whiteColor : NSColor.clearColor;
    if (moved) [self.input.inputContext invalidateCharacterCoordinates];
}
