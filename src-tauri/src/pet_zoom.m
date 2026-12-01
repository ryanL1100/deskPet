#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <stdatomic.h>

static atomic_bool previewActive;

bool deskpet_is_pinching(void) {
    return atomic_load_explicit(&previewActive, memory_order_relaxed);
}

@interface DeskPetPinch : NSMagnificationGestureRecognizer
@property NSSize baseSize;
@property double maximumScale;
@property NSRect anchorFrame;
@property NSRect targetFrame;
@property NSRect viewport;
@property NSRect workArea;
@property double gestureScale;
@property BOOL viewportReady;
@property BOOL previewInFlight;
@property BOOL previewChanged;
@property NSUInteger session;
@property (strong) NSTimer *settleTimer;
@end

@implementation DeskPetPinch
- (NSRect)frameAtScale:(double)scale {
    NSRect anchor = self.anchorFrame;
    NSRect work = self.workArea;
    NSSize base = self.baseSize;
    double maximum = fmax(0.7, fmin(self.maximumScale, fmin(NSWidth(work) / base.width, NSHeight(work) / base.height)));
    scale = fmax(0.7, fmin(scale, maximum));
    double dpi = self.view.window.backingScaleFactor;
    double width = round(base.width * scale * dpi) / dpi;
    double height = round(base.height * scale * dpi) / dpi;
    double x = round((NSMidX(anchor) - width / 2) * dpi) / dpi;
    x = fmax(NSMinX(work), fmin(x, NSMaxX(work) - width));
    double y = fmax(NSMinY(work), fmin(NSMinY(anchor), NSMaxY(work) - height));
    return NSMakeRect(x, y, width, height);
}

- (void)sendPreview {
    if (!self.viewportReady || self.previewInFlight || !self.previewChanged) return;

    self.previewInFlight = YES;
    self.previewChanged = NO;
    NSUInteger session = self.session;
    NSRect frame = self.targetFrame;
    NSRect viewport = self.viewport;
    double scale = NSWidth(frame) / self.baseSize.width;
    NSString *script = [NSString stringWithFormat:
        @"window.dispatchEvent(new CustomEvent('deskpet-pinch',{detail:{phase:'preview',scale:%f,x:%f,y:%f}}))",
        scale, NSMinX(frame) - NSMinX(viewport), NSMaxY(viewport) - NSMaxY(frame)];
    WKWebView *webview = (WKWebView *)self.view;
    __weak DeskPetPinch *weakSelf = self;
    [webview evaluateJavaScript:script completionHandler:^(id result, NSError *error) {
        (void)result;
        (void)error;
        DeskPetPinch *pinch = weakSelf;
        if (!pinch || pinch.session != session) return;
        pinch.previewInFlight = NO;
        [pinch sendPreview];
    }];
}

- (void)openViewport:(NSWindow *)window {
    self.viewport = NSUnionRect(self.targetFrame, [self frameAtScale:self.maximumScale]);
    self.viewportReady = NO;
    self.previewInFlight = NO;
    self.previewChanged = YES;
    atomic_store_explicit(&previewActive, true, memory_order_relaxed);
    NSUInteger session = ++self.session;
    WKWebView *webview = (WKWebView *)self.view;
    __weak DeskPetPinch *weakSelf = self;
    [webview evaluateJavaScript:
        @"window.dispatchEvent(new CustomEvent('deskpet-pinch',{detail:{phase:'start'}}))"
        completionHandler:^(id result, NSError *error) {
        (void)result;
        DeskPetPinch *pinch = weakSelf;
        if (!pinch || pinch.session != session || error) return;
        pinch.viewportReady = YES;
        if (!NSEqualRects(window.frame, pinch.viewport)) [window setFrame:pinch.viewport display:NO];
        [pinch sendPreview];
    }];
}

- (void)settle {
    self.settleTimer = nil;
    self.viewportReady = NO;
    self.session++;
    NSWindow *window = self.view.window;
    NSRect frame = self.targetFrame;
    NSString *script = [NSString stringWithFormat:
        @"window.dispatchEvent(new CustomEvent('deskpet-pinch',{detail:{phase:'end',scale:%f}}))",
        NSWidth(frame) / self.baseSize.width];
    if (window && !NSEqualRects(window.frame, frame)) [window setFrame:frame display:YES];
    WKWebView *webview = (WKWebView *)self.view;
    [webview evaluateJavaScript:script completionHandler:nil];
    atomic_store_explicit(&previewActive, false, memory_order_relaxed);
}

- (void)sendMagnification:(NSMagnificationGestureRecognizer *)gesture {
    NSWindow *window = gesture.view.window;
    switch (gesture.state) {
        case NSGestureRecognizerStateBegan: {
            if (!window) return;
            if (self.settleTimer) {
                [self.settleTimer invalidate];
                self.settleTimer = nil;
            } else {
                NSScreen *screen = window.screen ?: NSScreen.mainScreen;
                if (!screen) return;
                self.workArea = screen.visibleFrame;
                self.targetFrame = self.anchorFrame = window.frame;
                [self openViewport:window];
            }
            self.gestureScale = NSWidth(self.targetFrame) / self.baseSize.width;
            // AppKit can deliver the first nonzero magnification with Began.
            __attribute__((fallthrough));
        }
        case NSGestureRecognizerStateChanged:
        case NSGestureRecognizerStateEnded:
        case NSGestureRecognizerStateCancelled: {
            if (!deskpet_is_pinching()) return;
            if (gesture.state == NSGestureRecognizerStateBegan ||
                gesture.state == NSGestureRecognizerStateChanged ||
                (gesture.state == NSGestureRecognizerStateEnded && gesture.magnification != 0)) {
                double scale = self.gestureScale * (1.0 + gesture.magnification);
                self.targetFrame = [self frameAtScale:scale];
                self.previewChanged = YES;
                [self sendPreview];
            }
            if (gesture.state == NSGestureRecognizerStateEnded || gesture.state == NSGestureRecognizerStateCancelled) {
                __weak DeskPetPinch *weakSelf = self;
                self.settleTimer = [NSTimer timerWithTimeInterval:0.10 repeats:NO block:^(NSTimer *timer) {
                    (void)timer;
                    [weakSelf settle];
                }];
                [[NSRunLoop mainRunLoop] addTimer:self.settleTimer forMode:NSRunLoopCommonModes];
            }
            break;
        }
        default: break;
    }
}
@end

void deskpet_install_pinch(void *view, double width, double height, double maximumScale) {
    WKWebView *webview = (__bridge WKWebView *)view;
    DeskPetPinch *pinch = [[DeskPetPinch alloc] init];
    pinch.baseSize = NSMakeSize(width, height);
    pinch.maximumScale = maximumScale;
    pinch.target = pinch;
    pinch.action = @selector(sendMagnification:);
    webview.allowsMagnification = NO;
    [webview addGestureRecognizer:pinch];
}
