// Reuse UIKit's text-editing toolbar without a context-preview card.
#import <React/RCTView.h>
#import <React/RCTViewManager.h>
#import <React/RCTConvert.h>
#import <UIKit/UIKit.h>

@interface MonkeyTitleMenuView : RCTView <UIEditMenuInteractionDelegate, UIGestureRecognizerDelegate>
@property(nonatomic, copy) NSString *menuKey;
@property(nonatomic, copy) NSString *presentedKey;
@property(nonatomic, copy) NSString *pendingRenameKey;
@property(nonatomic) BOOL menuVisible;
@property(nonatomic) BOOL menuDismissing;
@property(nonatomic, copy) RCTDirectEventBlock onAction;
@property(nonatomic, strong) UIEditMenuInteraction *editMenu API_AVAILABLE(ios(16.0));
@end

@implementation MonkeyTitleMenuView
- (instancetype)initWithFrame:(CGRect)frame
{
  if ((self = [super initWithFrame:frame])) {
    if (@available(iOS 16.0, *)) {
      _editMenu = [[UIEditMenuInteraction alloc] initWithDelegate:self];
      [self addInteraction:_editMenu];
    }
    UILongPressGestureRecognizer *press = [[UILongPressGestureRecognizer alloc]
        initWithTarget:self action:@selector(didLongPress:)];
    press.minimumPressDuration = 0.5;
    press.allowableMovement = 8;
    press.cancelsTouchesInView = NO;
    press.delegate = self;
    [self addGestureRecognizer:press];
  }
  return self;
}

- (BOOL)canBecomeFirstResponder { return YES; }

- (BOOL)gestureRecognizer:(UIGestureRecognizer *)recognizer shouldReceiveTouch:(UITouch *)touch
{
  // Dismiss the composer on the UI thread, before a possible long press. The JS
  // root's delayed Keyboard.dismiss must not dismiss the new editing toolbar.
  [self.window endEditing:YES];
  return YES;
}

- (BOOL)gestureRecognizer:(UIGestureRecognizer *)recognizer
    shouldRecognizeSimultaneouslyWithGestureRecognizer:(UIGestureRecognizer *)other
{
  // The surrounding native gesture boundary owns drawer exclusion; it must not
  // prevent UIKit's recognizer from presenting the editing toolbar.
  return YES;
}

- (void)didLongPress:(UILongPressGestureRecognizer *)press
{
  if (press.state != UIGestureRecognizerStateBegan || !self.window) return;
  self.presentedKey = self.menuKey;
  self.menuVisible = YES;
  [self becomeFirstResponder];
  if (@available(iOS 16.0, *)) {
    UIEditMenuConfiguration *configuration = [UIEditMenuConfiguration
        configurationWithIdentifier:self.presentedKey
        sourcePoint:CGPointMake(CGRectGetMidX(self.bounds), CGRectGetMidY(self.bounds))];
    [self.editMenu presentEditMenuWithConfiguration:configuration];
  } else {
    UIMenuController *menu = UIMenuController.sharedMenuController;
    menu.menuItems = @[[[UIMenuItem alloc] initWithTitle:@"修改标题" action:@selector(renameTitle:)]];
    [menu showMenuFromView:self rect:self.bounds];
  }
}

- (UIMenu *)editMenuInteraction:(UIEditMenuInteraction *)interaction
    menuForConfiguration:(UIEditMenuConfiguration *)configuration
    suggestedActions:(NSArray<UIMenuElement *> *)suggestedActions API_AVAILABLE(ios(16.0))
{
  id identifier = configuration.identifier;
  NSString *key = [identifier isKindOfClass:NSString.class] ? (NSString *)identifier : @"";
  __weak typeof(self) weakSelf = self;
  UIAction *copy = [UIAction actionWithTitle:@"复制" image:nil identifier:nil
      handler:^(__kindof UIAction *action) { [weakSelf emitAction:@"copy" key:key]; }];
  UIAction *rename = [UIAction actionWithTitle:@"修改标题" image:nil identifier:nil
      handler:^(__kindof UIAction *action) { [weakSelf requestRename:key]; }];
  return [UIMenu menuWithTitle:@"" children:@[copy, rename]];
}

- (void)requestRename:(NSString *)key
{
  self.pendingRenameKey = key;
  if (@available(iOS 16.0, *)) {
    if (self.menuVisible || self.menuDismissing) [self.editMenu dismissMenu];
    else [self finishPendingRename];
  } else {
    [self finishPendingRename];
  }
}

- (void)finishPendingRename
{
  NSString *key = self.pendingRenameKey;
  self.pendingRenameKey = nil;
  if (key && self.window && [self.menuKey isEqualToString:key]) {
    [self resignFirstResponder];
    [self emitAction:@"rename" key:key];
  }
}

- (void)editMenuInteraction:(UIEditMenuInteraction *)interaction
    willDismissMenuForConfiguration:(UIEditMenuConfiguration *)configuration
    animator:(id<UIEditMenuInteractionAnimating>)animator API_AVAILABLE(ios(16.0))
{
  self.menuVisible = NO;
  self.menuDismissing = YES;
  __weak typeof(self) weakSelf = self;
  void (^finished)(void) = ^{
    weakSelf.menuDismissing = NO;
    [weakSelf finishPendingRename];
  };
  // Present the editor only after UIKit releases the menu's first responder.
  // Otherwise its dismissal can steal focus from the new text input.
  if (animator) [animator addCompletion:finished];
  else dispatch_async(dispatch_get_main_queue(), finished);
}

- (CGRect)editMenuInteraction:(UIEditMenuInteraction *)interaction
    targetRectForConfiguration:(UIEditMenuConfiguration *)configuration API_AVAILABLE(ios(16.0))
{
  return self.bounds;
}

- (void)emitAction:(NSString *)action key:(NSString *)key
{
  if (self.onAction && [self.menuKey isEqualToString:key]) {
    self.onAction(@{@"action": action, @"menuKey": key});
  }
}

- (BOOL)canPerformAction:(SEL)action withSender:(id)sender
{
  return action == @selector(copy:) || action == @selector(renameTitle:);
}
- (void)copy:(id)sender { [self emitAction:@"copy" key:self.presentedKey]; }
- (void)renameTitle:(id)sender { [self emitAction:@"rename" key:self.presentedKey]; }

- (void)dismissOwnMenu
{
  self.pendingRenameKey = nil;
  if (!self.presentedKey) return;
  if (@available(iOS 16.0, *)) [self.editMenu dismissMenu];
  else if (self.isFirstResponder) [UIMenuController.sharedMenuController hideMenu];
  self.presentedKey = nil;
}

- (void)setMenuKey:(NSString *)menuKey
{
  if (![_menuKey isEqualToString:menuKey]) [self dismissOwnMenu];
  _menuKey = [menuKey copy];
}

- (void)didMoveToWindow
{
  [super didMoveToWindow];
  if (!self.window) [self dismissOwnMenu];
}
@end

@interface MonkeyTitleContextMenuManager : RCTViewManager
@end
@implementation MonkeyTitleContextMenuManager
RCT_EXPORT_MODULE(MonkeyTitleContextMenu)
RCT_EXPORT_VIEW_PROPERTY(menuKey, NSString)
RCT_EXPORT_VIEW_PROPERTY(onAction, RCTDirectEventBlock)
- (UIView *)view { return [MonkeyTitleMenuView new]; }
+ (BOOL)requiresMainQueueSetup { return YES; }
@end

@interface MonkeyAttachmentButton : UIButton
@property(nonatomic, copy) NSString *fileLabel;
@property(nonatomic, copy) NSString *imageLabel;
@property(nonatomic) BOOL darkMode;
@property(nonatomic, copy) NSString *accentColor;
@property(nonatomic, copy) RCTDirectEventBlock onPickSource;
@property(nonatomic, copy) NSString *selection;
@end

@implementation MonkeyAttachmentButton
- (void)setFileLabel:(NSString *)label { _fileLabel = [label copy]; [self updateMenu]; }
- (void)setImageLabel:(NSString *)label { _imageLabel = [label copy]; [self updateMenu]; }
- (void)setDarkMode:(BOOL)darkMode { _darkMode = darkMode; [self applyAppearance]; }
- (void)setAccentColor:(NSString *)accentColor { _accentColor = [accentColor copy]; [self applyAppearance]; }
- (void)applyAppearance {
  if (@available(iOS 13.0, *)) {
    // 菜单由系统绘制，外观跟随来源视图；不设就会用系统主题，深色页面里弹出浅色菜单。
    self.overrideUserInterfaceStyle = self.darkMode ? UIUserInterfaceStyleDark : UIUserInterfaceStyleLight;
  }
  UIColor *accent = self.accentColor.length ? [RCTConvert UIColor:self.accentColor] : nil;
  if (accent) self.tintColor = accent;
}
- (void)updateMenu {
  if (!self.fileLabel || !self.imageLabel) return;
  __weak typeof(self) owner = self;
  UIAction *file = [UIAction actionWithTitle:self.fileLabel image:[UIImage systemImageNamed:@"doc"] identifier:nil handler:^(__kindof UIAction *action) { owner.selection = @"file"; }];
  UIAction *image = [UIAction actionWithTitle:self.imageLabel image:[UIImage systemImageNamed:@"photo"] identifier:nil handler:^(__kindof UIAction *action) { owner.selection = @"image"; }];
  self.menu = [UIMenu menuWithChildren:@[file, image]];
  [self applyAppearance];
  if (@available(iOS 16.0, *)) self.preferredMenuElementOrder = UIContextMenuConfigurationElementOrderFixed;
  self.showsMenuAsPrimaryAction = YES;
}
- (void)contextMenuInteraction:(UIContextMenuInteraction *)interaction willEndForConfiguration:(UIContextMenuConfiguration *)configuration animator:(id<UIContextMenuInteractionAnimating>)animator {
  [super contextMenuInteraction:interaction willEndForConfiguration:configuration animator:animator];
  void (^finish)(void) = ^{
    NSString *source = self.selection;
    self.selection = nil;
    if (source && self.window && self.onPickSource) self.onPickSource(@{@"source":source});
  };
  if (animator) [animator addCompletion:finish]; else dispatch_async(dispatch_get_main_queue(), finish);
}
@end

@interface MonkeyAttachmentMenuManager : RCTViewManager
@end
@implementation MonkeyAttachmentMenuManager
RCT_EXPORT_MODULE(MonkeyAttachmentMenu)
RCT_EXPORT_VIEW_PROPERTY(fileLabel, NSString)
RCT_EXPORT_VIEW_PROPERTY(imageLabel, NSString)
RCT_EXPORT_VIEW_PROPERTY(darkMode, BOOL)
RCT_EXPORT_VIEW_PROPERTY(accentColor, NSString)
RCT_EXPORT_VIEW_PROPERTY(onPickSource, RCTDirectEventBlock)
- (UIView *)view { return [MonkeyAttachmentButton buttonWithType:UIButtonTypeCustom]; }
+ (BOOL)requiresMainQueueSetup { return YES; }
@end
