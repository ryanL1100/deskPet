#include <Carbon/Carbon.h>
#include <stdbool.h>

static const EventHotKeyID follow_id = { 0x44735074, 1 };
static bool pressed;
extern void deskpet_toggle_follow_hotkey(void);

static OSStatus handle_follow_key(EventHandlerCallRef next, EventRef event, void *data) {
    (void)next;
    (void)data;
    EventHotKeyID id;
    OSStatus status = GetEventParameter(event, kEventParamDirectObject,
        typeEventHotKeyID, NULL, sizeof(id), NULL, &id);
    if (status != noErr || id.signature != follow_id.signature || id.id != follow_id.id) {
        return eventNotHandledErr;
    }
    if (GetEventKind(event) == kEventHotKeyReleased) {
        pressed = false;
    } else if (!pressed) {
        pressed = true;
        deskpet_toggle_follow_hotkey();
    }
    return noErr;
}

OSStatus deskpet_register_follow_hotkey(void) {
    static EventHotKeyRef hotkey;
    if (hotkey) return noErr;
    const EventTypeSpec events[] = {
        { kEventClassKeyboard, kEventHotKeyPressed },
        { kEventClassKeyboard, kEventHotKeyReleased },
    };
    EventTargetRef target = GetApplicationEventTarget();
    EventHandlerRef handler;
    OSStatus status = InstallEventHandler(target, handle_follow_key, 2, events, NULL, &handler);
    if (status != noErr) return status;
    status = RegisterEventHotKey(kVK_F10, 0, follow_id, target, 0, &hotkey);
    if (status != noErr) RemoveEventHandler(handler);
    return status;
}
