/** HeroUI Native controls shared by settings pages on Android, iOS and HarmonyOS. */
import React, {
  createContext,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  StyleSheet,
  Text,
  View,
  type PressableProps,
  type SwitchProps,
  type TextInputProps,
  type TextInput,
  type ViewProps,
  type ViewStyle,
  type StyleProp,
} from 'react-native';
import { Button } from 'heroui-native/button';
import { Card } from 'heroui-native/card';
import { TextField } from 'heroui-native/text-field';
import { Label } from 'heroui-native/label';
import { Description } from 'heroui-native/description';
import { FieldError } from 'heroui-native/field-error';
import { ControlField } from 'heroui-native/control-field';
import { Input } from 'heroui-native/input';
import { InputGroup } from 'heroui-native/input-group';
import { ListGroup } from 'heroui-native/list-group';
import { Switch } from 'heroui-native/switch';
import { Slider } from 'heroui-native/slider';
import { Select } from 'heroui-native/select';
import type { StepSliderProps } from '../../components/StepSlider';
import { HeroUINativeProviderRaw } from 'heroui-native/provider-raw';
import { PortalHost } from 'heroui-native/portal';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { ScopedTheme, ScopedVariables } from 'uniwind';
import { haptic, type HapticKind } from '../../lib/haptics';
import { HapticPressable, iconInteractionStyle } from '../HapticPressable';
import { useMotionReduced } from '../motion';
import { useTheme } from '../ThemeProvider';
import { INPUT_FOCUS_CLASS_NAME } from '../input-focus';
import { t } from '../../i18n';

/** Expand shorthand properties so library CSS edge/corner defaults cannot win. */
function explicitStyle(style: StyleProp<ViewStyle>): StyleProp<ViewStyle> {
  const value = StyleSheet.flatten(style);
  if (!value) return style;
  return [
    value,
    {
      paddingTop: value.paddingTop ?? value.paddingVertical ?? value.padding,
      paddingBottom:
        value.paddingBottom ?? value.paddingVertical ?? value.padding,
      paddingLeft:
        value.paddingLeft ?? value.paddingHorizontal ?? value.padding,
      paddingRight:
        value.paddingRight ?? value.paddingHorizontal ?? value.padding,
      borderTopLeftRadius: value.borderTopLeftRadius ?? value.borderRadius,
      borderTopRightRadius: value.borderTopRightRadius ?? value.borderRadius,
      borderBottomLeftRadius:
        value.borderBottomLeftRadius ?? value.borderRadius,
      borderBottomRightRadius:
        value.borderBottomRightRadius ?? value.borderRadius,
    },
  ];
}

const AppPortalHostContext = createContext<string | undefined>(undefined);
export function useAppPortalHost(): string | undefined {
  return useContext(AppPortalHostContext);
}

/** A dropdown anchored to the field, using the current native page's portal host. */
export function SettingsSelect<T extends string>({
  value,
  options,
  onChange,
  label,
  testID,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange(value: T): void;
  label: string;
  testID: string;
}) {
  const hostName = useAppPortalHost();
  const theme = useTheme();
  const overlayColor =
    theme.mode === 'dark' ? 'rgba(0,0,0,0.32)' : 'rgba(0,0,0,0.12)';
  return (
    <Select
      testID={testID}
      value={options.find(option => option.value === value)}
      onValueChange={option => {
        if (!option) return;
        const selected = options.find(item => item.value === option.value);
        if (selected) onChange(selected.value);
      }}
    >
      <Select.Trigger
        accessibilityLabel={label}
        style={[
          styles.selectTrigger,
          {
            minHeight: 48 * theme.scale,
            borderRadius: theme.radius.md,
            backgroundColor: theme.color.bgSubtle,
          },
        ]}
      >
        <Select.Value
          placeholder={t('c7.selectLabel', { label })}
          style={{
            ...theme.typography.inputSingleLine,
            color: theme.color.text,
          }}
        />
        <Select.TriggerIndicator />
      </Select.Trigger>
      <Select.Portal hostName={hostName} disableFullWindowOverlay>
        <Select.Overlay
          style={[
            StyleSheet.absoluteFillObject,
            {
              backgroundColor: overlayColor,
            },
          ]}
        />
        <Select.Content
          presentation="popover"
          width="trigger"
          placement="bottom"
          align="start"
          style={{
            ...styles.selectContent,
            backgroundColor:
              theme.mode === 'dark'
                ? theme.color.cardPressed
                : theme.color.card,
            borderRadius: theme.radius.lg,
            borderColor: theme.color.textFaint,
          }}
        >
          {options.map(option => (
            <Select.Item
              key={option.value}
              value={option.value}
              label={option.label}
            >
              <Select.ItemLabel
                style={{
                  ...theme.typography.listTitle,
                  color: theme.color.text,
                }}
              />
              <Select.ItemIndicator />
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Portal>
    </Select>
  );
}

/** Native pages and drawer Modals need their own overlay host and theme scope. */
export function SettingsScope({ children, style, ...props }: ViewProps) {
  const portalHost = useId();
  const theme = useTheme();
  const motionReduced = useMotionReduced();
  const variables = useMemo(
    () => ({
      '--background': theme.color.bg,
      '--foreground': theme.color.text,
      '--surface': theme.color.card,
      '--surface-foreground': theme.color.text,
      '--surface-secondary': theme.color.bgSubtle,
      '--surface-secondary-foreground': theme.color.text,
      '--surface-tertiary': theme.color.bgPressed,
      '--surface-tertiary-foreground': theme.color.text,
      '--overlay': theme.color.card,
      '--overlay-foreground': theme.color.text,
      '--muted': theme.color.textMuted,
      '--accent': theme.color.primary,
      '--accent-foreground': theme.color.primaryForeground,
      '--default':
        theme.mode === 'dark' ? theme.color.cardPressed : theme.color.bgPressed,
      '--default-foreground': theme.color.text,
      '--field-background': theme.color.bgSubtle,
      '--focus': theme.color.primary,
      '--separator': theme.color.border,
      '--field-foreground': theme.color.text,
      '--field-placeholder': theme.color.textFaint,
      '--border': theme.color.border,
      '--danger': theme.color.danger,
      '--danger-foreground': theme.color.onDark,
      '--danger-soft': theme.color.dangerBg,
      '--danger-soft-foreground': theme.color.danger,
      '--success': theme.color.success,
      '--success-soft': theme.color.successBg,
      '--success-soft-foreground': theme.color.success,
      '--warning': theme.color.warning,
      '--warning-soft': theme.color.warningBg,
      '--warning-soft-foreground': theme.color.warning,
      '--radius': `${8 * theme.scale}px`,
      '--field-radius': `${theme.radius.lg}px`,
    }),
    [theme],
  );
  return (
    <GestureHandlerRootView style={[styles.fill, style]} {...props}>
      <ScopedTheme theme={theme.mode}>
        <ScopedVariables variables={variables}>
          <HeroUINativeProviderRaw
            config={{
              animation: motionReduced ? 'disable-all' : undefined,
              textProps: { allowFontScaling: true },
              textInputProps: { allowFontScaling: true },
              devInfo: { stylingPrinciples: false },
            }}
          >
            <AppPortalHostContext.Provider value={portalHost}>
              {children}
              <View pointerEvents="box-none" style={styles.portalLayer}>
                <PortalHost name={portalHost} />
              </View>
            </AppPortalHostContext.Provider>
          </HeroUINativeProviderRaw>
        </ScopedVariables>
      </ScopedTheme>
    </GestureHandlerRootView>
  );
}

function SettingsCardRoot({ style, ...props }: ViewProps) {
  const theme = useTheme();
  const layout = StyleSheet.flatten(style);
  // Uniwind expands p-0 into edge properties. Explicit edges must also be
  // supplied here, otherwise RN gives those zeros priority over padding.
  const padding = {
    paddingTop:
      layout?.paddingTop ?? layout?.paddingVertical ?? layout?.padding ?? 0,
    paddingBottom:
      layout?.paddingBottom ?? layout?.paddingVertical ?? layout?.padding ?? 0,
    paddingLeft:
      layout?.paddingLeft ?? layout?.paddingHorizontal ?? layout?.padding ?? 0,
    paddingRight:
      layout?.paddingRight ?? layout?.paddingHorizontal ?? layout?.padding ?? 0,
  };
  return (
    <Card
      className="gap-0 p-0 shadow-none"
      style={explicitStyle([
        styles.card,
        {
          backgroundColor: theme.color.card,
          borderRadius: theme.radius.group,
        },
        style,
        padding,
      ])}
      {...props}
    />
  );
}

/** Generic controls keep app haptics; list rows use SettingsListGroup.Item. */
export function SettingsPressable({
  onPress,
  style,
  ...props
}: Omit<React.ComponentProps<typeof HapticPressable>, 'children'> & {
  children?: React.ReactNode;
}) {
  return (
    <HapticPressable
      {...props}
      style={state => [
        styles.touchTarget,
        typeof style === 'function' ? style(state) : style,
      ]}
      onPress={onPress}
    />
  );
}

function SettingsButtonRoot({
  children,
  disabled,
  style,
  onPress,
  onPressIn,
  onPressOut,
  variant = 'primary',
  size = 'md',
  isIconOnly = false,
  onHoverIn,
  onHoverOut,
  feedback = 'light',
  ...props
}: PressableProps & {
  variant?: React.ComponentProps<typeof Button>['variant'];
  size?: React.ComponentProps<typeof Button>['size'];
  isIconOnly?: boolean;
  feedback?: HapticKind | 'none';
}) {
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);
  const [hovered, setHovered] = useState(false);
  return (
    <Button
      {...props}
      variant={variant}
      size={size}
      isIconOnly={isIconOnly}
      onHoverIn={
        isIconOnly && !disabled
          ? e => {
              setHovered(true);
              onHoverIn?.(e);
            }
          : onHoverIn
      }
      onHoverOut={
        isIconOnly
          ? e => {
              setHovered(false);
              onHoverOut?.(e);
            }
          : onHoverOut
      }
      isDisabled={disabled ?? false}
      style={explicitStyle([
        styles.button,
        { borderRadius: theme.radius.lg },
        typeof style === 'function' ? style({ pressed }) : style,
        isIconOnly &&
          !disabled &&
          iconInteractionStyle(
            pressed,
            hovered,
            theme,
            variant === 'primary'
              ? theme.color.primary
              : variant === 'danger'
              ? theme.color.danger
              : undefined,
          ),
      ])}
      onPress={event => {
        if (feedback !== 'none') haptic(feedback);
        onPress?.(event);
      }}
      onPressIn={event => {
        setPressed(true);
        onPressIn?.(event);
      }}
      onPressOut={event => {
        setPressed(false);
        onPressOut?.(event);
      }}
    >
      {React.Children.map(
        typeof children === 'function' ? children({ pressed }) : children,
        child =>
          typeof child === 'string' || typeof child === 'number' ? (
            <SettingsButtonLabel>{child}</SettingsButtonLabel>
          ) : (
            child
          ),
      )}
    </Button>
  );
}

function SettingsInputRender(
  {
    style,
    embedded = false,
    grouped = false,
    ...props
  }: TextInputProps & { embedded?: boolean; grouped?: boolean },
  forwardedRef: React.ForwardedRef<TextInput>,
) {
  const theme = useTheme();
  const field = useContext(SettingsFieldContext);
  const InputComponent = grouped ? InputGroup.Input : Input;
  /*
    纵向对齐必须同时写进 style。
    鸿蒙（RNOH）的 TextInput viewConfig 没有声明 textAlignVertical 这个原生属性，
    只当 prop 传时会被 JS 侧按 validAttributes 过滤掉，文字退回原生默认的纵向居中；
    而 ReactNativeStyleAttributes 里收录了它，走 style 才到得了原生。
    Android / iOS 两条通道映射到同一个原生属性，结果一致，因此统一在这里补一份。
  */
  const { textAlignVertical } = props;
  const fieldRef = field?.inputRef;
  const setInputRef = useCallback(
    (node: TextInput | null) => {
      if (fieldRef) fieldRef.current = node;
      if (typeof forwardedRef === 'function') forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
    },
    [fieldRef, forwardedRef],
  );
  return (
    <InputComponent
      variant="secondary"
      underlineColorAndroid="transparent"
      ref={setInputRef}
      nativeID={props.nativeID ?? field?.inputID}
      accessibilityLabel={props.accessibilityLabel ?? field?.label}
      accessibilityLabelledBy={props.accessibilityLabelledBy ?? field?.labelID}
      accessibilityHint={props.accessibilityHint ?? field?.description}
      background={embedded ? null : undefined}
      className={
        embedded
          ? `${INPUT_FOCUS_CLASS_NAME} ios:outline-0 android:border-0 android:focus:border-0 shadow-none`
          : INPUT_FOCUS_CLASS_NAME
      }
      style={explicitStyle([
        styles.input,
        {
          // 不用 bgSubtle：浅色主题里它与页面同色，输入框会看不出边界
          backgroundColor: theme.color.fieldBg,
          borderRadius: theme.radius.lg,
          color: theme.color.text,
          ...(props.multiline
            ? theme.typography.input
            : theme.typography.inputSingleLine),
        },
        textAlignVertical ? { textAlignVertical } : null,
        style,
        embedded && styles.embeddedInput,
      ])}
      {...props}
    />
  );
}

export const SettingsInput = React.forwardRef(SettingsInputRender);

function SettingsInputGroupRoot(
  props: React.ComponentProps<typeof InputGroup>,
) {
  return <InputGroup {...props} />;
}
const SettingsGroupedInput = React.forwardRef<TextInput, TextInputProps>(
  (props, ref) => <SettingsInput {...props} ref={ref} grouped />,
);
export const SettingsInputGroup = Object.assign(SettingsInputGroupRoot, {
  Prefix: InputGroup.Prefix,
  Input: SettingsGroupedInput,
  Suffix: InputGroup.Suffix,
});

export function SettingsSwitch({
  value,
  onValueChange,
  disabled,
  trackColor: _track,
  thumbColor: _thumb,
  ios_backgroundColor: _ios,
  ...props
}: SwitchProps) {
  return (
    <Switch
      {...props}
      isSelected={value}
      isDisabled={disabled}
      onSelectedChange={onValueChange ?? undefined}
    />
  );
}

function SettingsButtonLabel({
  style,
  ...props
}: React.ComponentProps<typeof Button.Label>) {
  const theme = useTheme();
  return <Button.Label {...props} style={[theme.typography.label, style]} />;
}
export const SettingsButton = Object.assign(SettingsButtonRoot, {
  Label: SettingsButtonLabel,
});

function SettingsCardBody({
  style,
  ...props
}: React.ComponentProps<typeof Card.Body>) {
  return (
    <Card.Body
      {...props}
      className="flex-none gap-0"
      style={[styles.cardBody, style]}
    />
  );
}
function SettingsCardTitle({
  style,
  ...props
}: React.ComponentProps<typeof Card.Title>) {
  const theme = useTheme();
  return <Card.Title {...props} style={[theme.typography.title, style]} />;
}
function SettingsCardDescription({
  style,
  ...props
}: React.ComponentProps<typeof Card.Description>) {
  const theme = useTheme();
  return (
    <Card.Description
      {...props}
      style={[theme.typography.description, style]}
    />
  );
}
export const SettingsCard = Object.assign(SettingsCardRoot, {
  Header: Card.Header,
  Body: SettingsCardBody,
  Title: SettingsCardTitle,
  Description: SettingsCardDescription,
  Footer: Card.Footer,
});

function SettingsListRoot({
  style,
  className,
  ...props
}: React.ComponentProps<typeof ListGroup>) {
  const theme = useTheme();
  return (
    <ListGroup
      {...props}
      className={['gap-0 p-0 shadow-none', className].filter(Boolean).join(' ')}
      style={explicitStyle([
        {
          backgroundColor: theme.color.card,
          borderRadius: theme.radius.group,
          padding: 0,
          overflow: 'hidden',
        },
        style,
      ])}
    />
  );
}
function SettingsListItem({
  style,
  onPress,
  onLongPress,
  ...props
}: React.ComponentProps<typeof ListGroup.Item>) {
  const theme = useTheme();
  return (
    <ListGroup.Item
      {...props}
      style={state =>
        explicitStyle([
          styles.listItem,
          typeof style === 'function' ? style(state) : style,
          state.pressed && !props.disabled && (onPress || onLongPress)
            ? { backgroundColor: theme.color.cardPressed }
            : undefined,
        ])
      }
      onPress={
        onPress
          ? event => {
              haptic('light');
              onPress(event);
            }
          : undefined
      }
      onLongPress={
        onLongPress
          ? event => {
              haptic('medium');
              onLongPress(event);
            }
          : undefined
      }
    />
  );
}
function SettingsItemTitle({
  style,
  ...props
}: React.ComponentProps<typeof ListGroup.ItemTitle>) {
  const theme = useTheme();
  return (
    <ListGroup.ItemTitle
      {...props}
      style={[theme.typography.listTitle, style]}
    />
  );
}
function SettingsItemDescription({
  style,
  ...props
}: React.ComponentProps<typeof ListGroup.ItemDescription>) {
  const theme = useTheme();
  return (
    <ListGroup.ItemDescription
      {...props}
      style={[theme.typography.description, style]}
    />
  );
}
export const SettingsListGroup = Object.assign(SettingsListRoot, {
  Item: SettingsListItem,
  ItemPrefix: ListGroup.ItemPrefix,
  ItemContent: ListGroup.ItemContent,
  ItemTitle: SettingsItemTitle,
  ItemDescription: SettingsItemDescription,
  ItemSuffix: ListGroup.ItemSuffix,
});

const SettingsFieldContext = createContext<{
  inputID: string;
  labelID: string;
  label: string;
  description?: string;
  inputRef: React.RefObject<TextInput | null>;
} | null>(null);

/** One field owns its label, input semantics, disabled state and validation message. */
export function SettingsField({
  label,
  description,
  error,
  children,
  style,
  isRequired,
  isDisabled,
  ...props
}: React.ComponentProps<typeof TextField> & {
  label: string;
  description?: string;
  error?: string;
}) {
  const id = useId();
  const inputRef = useRef<TextInput>(null);
  const theme = useTheme();
  const context = useMemo(
    () => ({
      inputID: `${id}-input`,
      labelID: `${id}-label`,
      label,
      description,
      inputRef,
    }),
    [id, label, description],
  );
  return (
    <TextField
      {...props}
      isRequired={isRequired}
      isDisabled={isDisabled}
      isInvalid={Boolean(error)}
      style={[styles.field, style]}
    >
      <SettingsFieldContext.Provider value={context}>
        <Label onPress={() => inputRef.current?.focus()}>
          <Label.Text
            nativeID={context.labelID}
            style={theme.typography.section}
          >
            {label}
          </Label.Text>
        </Label>
        {children}
        {description ? (
          <Description style={theme.typography.description}>
            {description}
          </Description>
        ) : null}
        <FieldError
          testID={`${props.testID ?? context.inputID}-error`}
          styles={{ text: theme.typography.description }}
          accessibilityLiveRegion="polite"
        >
          {error}
        </FieldError>
      </SettingsFieldContext.Provider>
    </TextField>
  );
}

/** The row and its indicator share one controlled value and one change callback. */
export function SettingsControlField({
  label,
  description,
  value,
  onValueChange,
  disabled,
  style,
  testID,
}: {
  label: string;
  description: string;
  value: boolean;
  onValueChange(value: boolean): void;
  disabled?: boolean;
  style?: React.ComponentProps<typeof ControlField>['style'];
  testID: string;
}) {
  const theme = useTheme();
  return (
    <ControlField
      testID={testID}
      isSelected={value}
      onSelectedChange={onValueChange}
      isDisabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={description}
      accessibilityState={{ checked: value, disabled: Boolean(disabled) }}
      style={
        typeof style === 'function'
          ? state => [styles.controlRow, style(state)]
          : [styles.controlRow, style]
      }
    >
      <View style={styles.controlBody}>
        <Label>
          <Label.Text style={theme.typography.listTitle}>{label}</Label.Text>
        </Label>
        <Description style={theme.typography.description}>
          {description}
        </Description>
      </View>
      <ControlField.Indicator
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    </ControlField>
  );
}

const styles = StyleSheet.create({
  selectTrigger: { borderWidth: 0 },
  selectContent: {
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.24,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 12,
  },
  // Overlays must cover fixed headers as well as scrollable page content.
  portalLayer: { ...StyleSheet.absoluteFillObject, zIndex: 1000 },
  cardBody: { flexGrow: 0, flexShrink: 0 },
  listItem: { minHeight: 44, flexDirection: 'row', padding: 0 },
  field: { gap: 6 },
  controlRow: {
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
  controlBody: { flex: 1, minWidth: 0, gap: 2 },
  sliderLabels: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  card: { overflow: 'hidden' },
  fill: { flex: 1 },
  touchTarget: { minHeight: 44, flexDirection: 'column', padding: 0 },
  button: { minHeight: 44 },
  // Embedded inputs share the composer card's boundary and focus feedback.
  embeddedInput: {
    backgroundColor: 'transparent',
    outlineWidth: 0,
    outlineColor: 'transparent',
    borderWidth: 0,
    borderTopWidth: 0,
    borderBottomWidth: 0,
    borderLeftWidth: 0,
    borderRightWidth: 0,
    borderColor: 'transparent',
    shadowOpacity: 0,
    elevation: 0,
  },
  input: {
    minHeight: 46,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
});

/** Index-based steps keep nonstandard saved token limits intact. */
export function SettingsStepSlider({
  steps,
  value,
  onChange,
  formatStep = String,
  disabled,
  testID,
  label = t('vx.numericValue'),
  logarithmic = false,
}: StepSliderProps & { label?: string; logarithmic?: boolean }) {
  const theme = useTheme();
  const index = steps.reduce(
    (best, step, next) =>
      Math.abs(step - value) < Math.abs((steps[best] ?? 0) - value)
        ? next
        : best,
    0,
  );
  const last = Math.max(0, steps.length - 1);
  const positions = logarithmic
    ? steps.map(stepValue => Math.log2(Math.max(1, stepValue)))
    : steps.map((_, stepIndex) => stepIndex);
  const sliderTrackStyle = { borderRadius: theme.radius.pill };
  const firstPosition = positions[0] ?? 0;
  const span = Math.max(0.001, (positions[last] ?? 0) - firstPosition);
  const positionAt = (stepIndex: number) =>
    (((positions[stepIndex] ?? firstPosition) - firstPosition) / span) * 1000;
  return (
    <View testID={testID}>
      <Text
        style={{
          color: theme.color.primary,
          ...theme.typography.title,
          marginBottom: theme.space.md,
        }}
      >
        {formatStep(value)}
      </Text>
      <Slider
        value={positionAt(index)}
        minValue={0}
        maxValue={1000}
        step={1}
        isDisabled={disabled || last === 0}
        onChange={next => {
          const position = Array.isArray(next) ? next[0] : next;
          const nearest = steps.reduce(
            (best, _, stepIndex) =>
              Math.abs(positionAt(stepIndex) - position) <
              Math.abs(positionAt(best) - position)
                ? stepIndex
                : best,
            0,
          );
          onChange(nearest);
        }}
      >
        <Slider.Track style={sliderTrackStyle}>
          <Slider.Fill style={sliderTrackStyle} />
          <Slider.Thumb
            style={sliderTrackStyle}
            styles={{ thumbKnob: sliderTrackStyle }}
            accessibilityRole="adjustable"
            accessibilityLabel={label}
            accessibilityValue={{
              min: steps[0] ?? 0,
              max: steps[last] ?? 0,
              now: value,
              text: formatStep(value),
            }}
            accessibilityActions={[
              { name: 'increment' },
              { name: 'decrement' },
            ]}
            onAccessibilityAction={event => {
              if (disabled) return;
              const next = Math.max(
                0,
                Math.min(
                  last,
                  index +
                    (event.nativeEvent.actionName === 'increment' ? 1 : -1),
                ),
              );
              if (next !== index) onChange(next);
            }}
          />
        </Slider.Track>
      </Slider>
      <View style={styles.sliderLabels}>
        <Text
          style={{ color: theme.color.textMuted, ...theme.typography.caption }}
        >
          {formatStep(steps[0] ?? 0)}
        </Text>
        <Text
          style={{ color: theme.color.textMuted, ...theme.typography.caption }}
        >
          {formatStep(steps[last] ?? 0)}
        </Text>
      </View>
    </View>
  );
}
