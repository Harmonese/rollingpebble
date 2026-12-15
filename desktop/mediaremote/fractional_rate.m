// Rolling Pebble's fractional-rate extension to the bundled MediaRemote Adapter.
// Integer speeds continue to use the unmodified upstream entry point.
#import <Foundation/Foundation.h>
#include <dlfcn.h>
#include <errno.h>
#include <math.h>
#include <stdlib.h>

static BOOL RPParseRate(const char *text, double *rate) {
    if (!text || !*text) return NO;
    char *end = NULL;
    errno = 0;
    double value = strtod(text, &end);
    if (errno || end == text || *end || !isfinite(value) || value < 1.0 / 3.0 || value > 3.0)
        return NO;
    *rate = value;
    return YES;
}

static NSDictionary *RPRateOptions(NSString *key, double rate) {
    return @{key: @(rate)};
}

static BOOL RPRateSucceeded(unsigned int error, NSArray *statuses) {
    if (error || ![statuses isKindOfClass:NSArray.class] || statuses.count == 0) return NO;
    for (id status in statuses) {
        if (![status isKindOfClass:NSNumber.class] || [status doubleValue] != 0) return NO;
    }
    return YES;
}

#ifndef RP_RATE_TESTING
void adapter_rate_env(void) {
    @autoreleasepool {
        double rate;
        if (!RPParseRate(getenv("MEDIAREMOTEADAPTER_PARAM_adapter_rate_0_speed"), &rate)) exit(1);
        void *handle = dlopen("/System/Library/PrivateFrameworks/MediaRemote.framework/MediaRemote", RTLD_NOW);
        if (!handle) exit(1);
        typedef bool (*SendToApp)(int, id, void *, id, unsigned int, dispatch_queue_t,
                                 void (^)(unsigned int, CFArrayRef));
        SendToApp send = (SendToApp)dlsym(handle, "MRMediaRemoteSendCommandToApp");
        CFStringRef *key = (CFStringRef *)dlsym(handle, "kMRMediaRemoteOptionPlaybackRate");
        if (!send || !key || !*key) exit(1);
        dispatch_semaphore_t finished = dispatch_semaphore_create(0);
        __block BOOL succeeded = NO;
        BOOL accepted = send(19, RPRateOptions((__bridge NSString *)*key, rate), NULL, nil, 0,
            dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^(unsigned int error, CFArrayRef statuses) {
                succeeded = RPRateSucceeded(error, (__bridge NSArray *)statuses);
                dispatch_semaphore_signal(finished);
            });
        // Leave headroom within the native controller's 800 ms process deadline.
        if (!accepted || dispatch_semaphore_wait(finished, dispatch_time(DISPATCH_TIME_NOW, 450 * NSEC_PER_MSEC))
            || !succeeded) exit(1);
    }
}
#endif
