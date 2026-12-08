#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <stdatomic.h>

static atomic_bool previewActive;

bool deskpet_is_pinching(void) {
    return atomic_load_explicit(&previewActive, memory_order_relaxed);
}

bool deskpet_fn_is_held(void) {
    return (NSEvent.modifierFlags & NSEventModifierFlagFunction) != 0;
}

static NSRect petBody(NSRect frame) {
    // Keep the window's outer ring available for dragging (isPetEdge in pet.ts).
    CGFloat edge = fmin(NSWidth(frame), NSHeight(frame)) * 0.12;
    return NSInsetRect(frame, edge, edge);
}

static NSPoint clampedOrigin(NSPoint origin, NSSize size, NSRect workArea) {
    return NSMakePoint(fmax(NSMinX(workArea), fmin(origin.x, NSMaxX(workArea) - size.width)),
                       fmax(NSMinY(workArea), fmin(origin.y, NSMaxY(workArea) - size.height)));
}

static NSPoint evasionOrigin(NSRect frame, NSRect workArea, NSPoint cursor) {
    const CGFloat gap = 16;
    NSPoint candidates[] = {
        NSMakePoint(cursor.x + gap, NSMinY(frame)),
        NSMakePoint(cursor.x - NSWidth(frame) - gap, NSMinY(frame)),
        NSMakePoint(NSMinX(frame), cursor.y + gap),
        NSMakePoint(NSMinX(frame), cursor.y - NSHeight(frame) - gap),
    };
    NSPoint best = frame.origin;
    CGFloat shortest = INFINITY;
    for (NSUInteger i = 0; i < sizeof(candidates) / sizeof(candidates[0]); i++) {
        NSPoint origin = clampedOrigin(candidates[i], frame.size, workArea);
        NSRect target = {origin, frame.size};
        if (!NSContainsRect(workArea, target) || NSPointInRect(cursor, NSInsetRect(target, -1, -1))) continue;
        CGFloat distance = hypot(origin.x - NSMinX(frame), origin.y - NSMinY(frame));
        if (distance < shortest) {
            shortest = distance;
            best = origin;
        }
    }
    return best;
}

bool deskpet_evade_pointer(void *view) {
    NSWindow *window = ((__bridge WKWebView *)view).window;
    if (!window.isVisible || deskpet_is_pinching() || deskpet_fn_is_held() || NSEvent.pressedMouseButtons) return false;
    NSRect frame = window.frame;
    NSPoint cursor = NSEvent.mouseLocation;
    if (!NSPointInRect(cursor, petBody(frame))) return false;

    NSScreen *screen = window.screen ?: NSScreen.mainScreen;
    for (NSScreen *candidate in NSScreen.screens) {
        if (NSPointInRect(cursor, candidate.frame)) {
            screen = candidate;
            break;
        }
    }
    if (!screen) return false;
    NSPoint origin = evasionOrigin(frame, screen.visibleFrame, cursor);
    if (NSEqualPoints(origin, frame.origin)) return false;
    [window setFrameOrigin:origin];
    return true;
}

@interface DeskPetPinch : NSMagnificationGestureRecognizer <NSGestureRecognizerDelegate>
@property NSSize baseSize;
@property double maximumScale;
@property NSRect anchorFrame;
@property NSPoint anchorFraction;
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
- (BOOL)gestureRecognizerShouldBegin:(NSGestureRecognizer *)gesture {
    NSWindow *window = gesture.view.window;
    if (!window || NSEvent.pressedMouseButtons) return NO;
    // The preview viewport is bigger than the visible pet while a pinch settles.
    NSRect frame = deskpet_is_pinching() ? self.targetFrame : window.frame;
    NSPoint cursor = NSEvent.mouseLocation;
    return NSPointInRect(cursor, frame) && !NSPointInRect(cursor, petBody(frame));
}

- (NSRect)frameAtScale:(double)scale {
    NSRect anchor = self.anchorFrame;
    NSRect work = self.workArea;
    NSSize base = self.baseSize;
    double maximum = fmax(0.7, fmin(self.maximumScale, fmin(NSWidth(work) / base.width, NSHeight(work) / base.height)));
    scale = fmax(0.7, fmin(scale, maximum));
    double dpi = self.view.window.backingScaleFactor;
    double width = round(base.width * scale * dpi) / dpi;
    double height = round(base.height * scale * dpi) / dpi;
    NSPoint fraction = self.anchorFraction;
    double x = round((NSMinX(anchor) + (NSWidth(anchor) - width) * fraction.x) * dpi) / dpi;
    double y = round((NSMinY(anchor) + (NSHeight(anchor) - height) * fraction.y) * dpi) / dpi;
    NSSize size = NSMakeSize(width, height);
    return (NSRect){clampedOrigin(NSMakePoint(x, y), size, work), size};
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
                NSPoint cursor = NSEvent.mouseLocation;
                NSRect frame = self.anchorFrame;
                self.anchorFraction = NSMakePoint(
                    fmax(0, fmin(1, (cursor.x - NSMinX(frame)) / NSWidth(frame))),
                    fmax(0, fmin(1, (cursor.y - NSMinY(frame)) / NSHeight(frame))));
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
    pinch.delegate = pinch;
    pinch.target = pinch;
    pinch.action = @selector(sendMagnification:);
    webview.allowsMagnification = NO;
    [webview addGestureRecognizer:pinch];
}
