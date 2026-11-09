/**
 * Conversation blur uses UIKit's continuous effect interpolation, not a default
 * material whose radius is rounded to integers. The view starts hidden with no
 * effect and always hides at zero, including before Fabric applies first props.
 */
#import <React/RCTViewManager.h>
#import <UIKit/UIKit.h>
#import <math.h>

@interface MonkeyConversationBlurView : UIView
@property (nonatomic) CGFloat intensity;
@property (nonatomic) BOOL dark;
@property (nonatomic, strong) UIVisualEffectView *effectView;
@property (nonatomic, strong) UIViewPropertyAnimator *effectAnimator;
@end

@implementation MonkeyConversationBlurView

- (instancetype)initWithFrame:(CGRect)frame
{
  if ((self = [super initWithFrame:frame])) {
    self.backgroundColor = UIColor.clearColor;
    self.opaque = NO;
    self.userInteractionEnabled = NO;
    self.hidden = YES;
    _effectView = [[UIVisualEffectView alloc] initWithEffect:nil];
    _effectView.userInteractionEnabled = NO;
    _effectView.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    [self addSubview:_effectView];
  }
  return self;
}

- (void)layoutSubviews
{
  [super layoutSubviews];
  self.effectView.frame = self.bounds;
}

- (void)prepareAnimator
{
  [self.effectAnimator stopAnimation:YES];
  self.effectView.effect = nil;
  UIBlurEffect *effect = [UIBlurEffect effectWithStyle:self.dark ? UIBlurEffectStyleDark : UIBlurEffectStyleLight];
  __weak UIVisualEffectView *effectView = self.effectView;
  self.effectAnimator = [[UIViewPropertyAnimator alloc] initWithDuration:1 curve:UIViewAnimationCurveLinear animations:^{
    effectView.effect = effect;
  }];
  self.effectAnimator.scrubsLinearly = YES;
  [self.effectAnimator startAnimation];
  [self.effectAnimator pauseAnimation];
}

- (void)applyIntensity
{
  BOOL visible = self.intensity > 0 && !UIAccessibilityIsReduceTransparencyEnabled();
  self.hidden = !visible;
  if (!visible) {
    // Removing the effect makes zero exact, rather than relying on material tint.
    [self.effectAnimator stopAnimation:YES];
    self.effectAnimator = nil;
    self.effectView.effect = nil;
    return;
  }
  if (!self.effectAnimator) [self prepareAnimator];
  self.effectAnimator.fractionComplete = self.intensity;
}

- (void)setIntensity:(CGFloat)intensity
{
  _intensity = isfinite(intensity) ? MAX(0, MIN(0.1, intensity)) : 0;
  [self applyIntensity];
}

- (void)setDark:(BOOL)dark
{
  if (_dark == dark) return;
  _dark = dark;
  [self.effectAnimator stopAnimation:YES];
  self.effectAnimator = nil;
  [self applyIntensity];
}

- (void)didMoveToWindow
{
  [super didMoveToWindow];
  if (self.window) [self applyIntensity];
  else {
    [self.effectAnimator stopAnimation:YES];
    self.effectAnimator = nil;
    self.effectView.effect = nil;
    self.hidden = YES;
  }
}

- (void)dealloc
{
  [self.effectAnimator stopAnimation:YES];
}
@end

@interface MonkeyConversationBlurManager : RCTViewManager
@end

@implementation MonkeyConversationBlurManager
RCT_EXPORT_MODULE(MonkeyConversationBlur)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (UIView *)view { return [MonkeyConversationBlurView new]; }
RCT_EXPORT_VIEW_PROPERTY(intensity, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(dark, BOOL)
@end
