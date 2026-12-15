#define RP_RATE_TESTING
#import "fractional_rate.m"

int main(void) {
    @autoreleasepool {
        double rate = 0;
        for (NSString *text in @[@"0.3333333333333333", @"0.5", @"0.75", @"1.25", @"1.5", @"2.75", @"3"]) {
            NSCAssert(RPParseRate(text.UTF8String, &rate), @"Valid rate rejected");
            NSDictionary *options = RPRateOptions(@"kMRMediaRemoteOptionPlaybackRate", rate);
            NSCAssert([options[@"kMRMediaRemoteOptionPlaybackRate"] doubleValue] == rate, @"Rate lost precision");
        }
        for (NSString *text in @[@"", @"nan", @"inf", @"-1", @"0", @"0.3", @"3.1", @"1.5oops", @"1e999"]) {
            NSCAssert(!RPParseRate(text.UTF8String, &rate), @"Invalid rate accepted");
        }
        NSCAssert(!RPParseRate(NULL, &rate), @"Missing rate accepted");
        NSCAssert(RPRateSucceeded(0, @[@0]), @"Success rejected");
        NSCAssert(RPRateSucceeded(0, @[@0, @0]), @"Success rejected");
        for (NSArray *statuses in @[@[], @[@404], @[@0, @404], @[@"0"], @[@0.5]]) {
            NSCAssert(!RPRateSucceeded(0, statuses), @"Non-success reply accepted");
        }
        NSCAssert(!RPRateSucceeded(0, nil), @"Missing reply accepted");
        NSCAssert(!RPRateSucceeded(8, @[@0]), @"Transport error accepted");
        puts("Fractional rate: parsing, bounds, precision and execution replies passed.");
    }
}
