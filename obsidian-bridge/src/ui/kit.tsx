/**
 * The handful of building blocks every screen is made of.
 */

import React, {useEffect, useRef, useState} from 'react';
import {
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import {faint, font, ink, paper, space, styles, touch} from './theme';

export function T(props: {
  children?: React.ReactNode;
  style?: StyleProp<TextStyle>;
  bold?: boolean;
  small?: boolean;
  lines?: number;
}) {
  return (
    <Text
      numberOfLines={props.lines}
      style={[props.small ? styles.small : styles.text, props.bold ? styles.bold : null, props.style]}>
      {props.children}
    </Text>
  );
}

export function Heading(props: {children?: React.ReactNode}) {
  return <Text style={styles.heading}>{props.children}</Text>;
}

export function Gap(props: {size?: number}) {
  return <View style={{height: space * (props.size ?? 2)}} />;
}

interface ButtonProps {
  label: string;
  onPress: () => void;
  /** `primary` is filled black; `plain` has no border. */
  kind?: 'primary' | 'outline' | 'plain';
  disabled?: boolean;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Pressing inverts the button at once: the only feedback e-ink shows quickly. */
export function Button({label, onPress, kind = 'outline', disabled, compact, style, testID}: ButtonProps) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{disabled: disabled === true}}
      disabled={disabled}
      onPress={onPress}
      style={({pressed}) => {
        const filled = (kind === 'primary') !== pressed;
        return [
          {
            minHeight: compact ? 44 : touch,
            paddingHorizontal: space * (compact ? 1.5 : 2.5),
            alignItems: 'center',
            justifyContent: 'center',
            borderWidth: kind === 'plain' ? 0 : 2,
            borderColor: ink,
            borderRadius: 6,
            backgroundColor: filled ? ink : paper,
            opacity: disabled ? 0.35 : 1,
          },
          style,
        ];
      }}>
      {({pressed}) => (
        <Text
          numberOfLines={2}
          style={{
            color: (kind === 'primary') !== pressed ? paper : ink,
            fontSize: compact ? font.small : font.body,
            fontWeight: 'bold',
            textAlign: 'center',
          }}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/** A button that has to be pressed twice, for things that cannot be undone. */
export function ConfirmButton(props: {label: string; confirm: string; onConfirm: () => void; disabled?: boolean}) {
  const [armed, setArmed] = useState(false);
  return (
    <Button
      label={armed ? props.confirm : props.label}
      kind={armed ? 'primary' : 'outline'}
      disabled={props.disabled}
      onPress={() => {
        if (armed) {
          setArmed(false);
          props.onConfirm();
        } else {
          setArmed(true);
        }
      }}
    />
  );
}

interface ScreenProps {
  title: string;
  onBack?: () => void;
  backLabel?: string;
  right?: React.ReactNode;
  footer?: React.ReactNode;
  /** Set to false when the screen lays out its own scrolling or paging. */
  scroll?: boolean;
  children?: React.ReactNode;
}

export function Screen({title, onBack, backLabel, right, footer, scroll = true, children}: ScreenProps) {
  return (
    <View style={styles.fill}>
      <View style={[styles.row, {minHeight: touch + space, paddingHorizontal: space * 1.5}]}>
        {onBack ? <Button label={backLabel ?? '< Back'} onPress={onBack} kind="plain" compact testID="back" /> : null}
        <Text numberOfLines={1} style={[styles.title, {flex: 1, marginHorizontal: space}]}>
          {title}
        </Text>
        {right}
      </View>
      <View style={styles.rule} />
      {scroll ? (
        <ScrollView
          style={styles.fill}
          contentContainerStyle={{padding: space * 2, paddingBottom: space * 6}}
          keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      ) : (
        <View style={styles.fill}>{children}</View>
      )}
      {footer ? (
        <>
          <View style={styles.rule} />
          <View style={{padding: space * 1.5}}>{footer}</View>
        </>
      ) : null}
    </View>
  );
}

/** A line in a list: a title, an optional second line, an optional value on the right. */
export function Row(props: {
  title: string;
  detail?: string;
  value?: string;
  onPress?: () => void;
  bold?: boolean;
  testID?: string;
}) {
  const body = (pressed: boolean) => (
    <View
      style={[
        styles.row,
        {
          minHeight: touch + 4,
          paddingVertical: space,
          paddingHorizontal: space * 1.5,
          backgroundColor: pressed ? ink : paper,
        },
      ]}>
      <View style={{flex: 1}}>
        <Text numberOfLines={2} style={[styles.text, props.bold ? styles.bold : null, {color: pressed ? paper : ink}]}>
          {props.title}
        </Text>
        {props.detail ? (
          <Text numberOfLines={2} style={[styles.small, {color: pressed ? paper : ink}]}>
            {props.detail}
          </Text>
        ) : null}
      </View>
      {props.value ? (
        <Text
          numberOfLines={1}
          style={[styles.small, {color: pressed ? paper : ink, marginLeft: space, maxWidth: '45%'}]}>
          {props.value}
        </Text>
      ) : null}
      {props.onPress ? (
        <Text style={[styles.text, styles.bold, {color: pressed ? paper : ink, marginLeft: space}]}>{'>'}</Text>
      ) : null}
    </View>
  );
  return (
    <View>
      {props.onPress ? (
        <Pressable
          testID={props.testID}
          accessibilityRole="button"
          accessibilityLabel={props.title}
          onPress={props.onPress}>
          {({pressed}) => body(pressed)}
        </Pressable>
      ) : (
        body(false)
      )}
      <View style={styles.hairline} />
    </View>
  );
}

/** A square that is filled when ticked. Drawn, so it does not depend on a font. */
export function Box(props: {checked: boolean; size?: number}) {
  const size = props.size ?? 26;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderWidth: 2,
        borderColor: ink,
        borderRadius: 4,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: paper,
      }}>
      {props.checked ? <View style={{width: size - 12, height: size - 12, backgroundColor: ink}} /> : null}
    </View>
  );
}

export function Check(props: {label: string; detail?: string; value: boolean; onChange: (value: boolean) => void}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={props.label}
      accessibilityState={{checked: props.value}}
      onPress={() => props.onChange(!props.value)}
      style={[styles.row, {minHeight: touch, paddingVertical: space}]}>
      <Box checked={props.value} />
      <View style={{flex: 1, marginLeft: space * 1.5}}>
        <Text style={styles.text}>{props.label}</Text>
        {props.detail ? <Text style={styles.small}>{props.detail}</Text> : null}
      </View>
    </Pressable>
  );
}

/** One of a few options, shown side by side. */
export function Choice<V extends string | number>(props: {
  label?: string;
  options: Array<{value: V; label: string}>;
  value: V;
  onChange: (value: V) => void;
}) {
  return (
    <View style={{marginVertical: space}}>
      {props.label ? <Text style={[styles.text, styles.bold, {marginBottom: space / 2}]}>{props.label}</Text> : null}
      <View style={{flexDirection: 'row', flexWrap: 'wrap'}}>
        {props.options.map(option => {
          const selected = option.value === props.value;
          return (
            <Pressable
              key={String(option.value)}
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{selected}}
              onPress={() => props.onChange(option.value)}
              style={{
                minHeight: 48,
                paddingHorizontal: space * 2,
                marginRight: space,
                marginBottom: space,
                justifyContent: 'center',
                borderWidth: 2,
                borderColor: ink,
                borderRadius: 6,
                backgroundColor: selected ? ink : paper,
              }}>
              <Text
                style={{color: selected ? paper : ink, fontSize: font.body, fontWeight: selected ? 'bold' : 'normal'}}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/**
 * A text box. What is typed is handed over when the box is left, not on
 * every key, so settings are not saved (and the screen not redrawn) per letter.
 */
export function Field(props: {
  label: string;
  value: string;
  onCommit: (text: string) => void;
  hint?: string;
  placeholder?: string;
  secret?: boolean;
  multiline?: boolean;
  testID?: string;
}) {
  const [text, setText] = useState(props.value);
  const latest = useRef(props.value);
  useEffect(() => {
    if (props.value !== latest.current) {
      latest.current = props.value;
      setText(props.value);
    }
  }, [props.value]);
  const commit = () => {
    if (text !== latest.current) {
      latest.current = text;
      props.onCommit(text);
    }
  };
  return (
    <View style={{marginVertical: space}}>
      <Text style={[styles.text, styles.bold]}>{props.label}</Text>
      <TextInput
        testID={props.testID}
        accessibilityLabel={props.label}
        value={text}
        onChangeText={setText}
        onBlur={commit}
        onEndEditing={commit}
        onSubmitEditing={commit}
        placeholder={props.placeholder}
        placeholderTextColor={faint}
        secureTextEntry={props.secret}
        multiline={props.multiline}
        autoCapitalize="none"
        autoCorrect={false}
        underlineColorAndroid="transparent"
        style={{
          minHeight: props.multiline ? 140 : 52,
          borderWidth: 2,
          borderColor: ink,
          borderRadius: 6,
          paddingHorizontal: space * 1.5,
          paddingVertical: space,
          color: ink,
          backgroundColor: paper,
          fontSize: font.body,
          textAlignVertical: props.multiline ? 'top' : 'center',
        }}
      />
      {props.hint ? <Text style={[styles.small, {marginTop: space / 2}]}>{props.hint}</Text> : null}
    </View>
  );
}

/** A framed message. `warn` gets a heavier frame. */
export function Notice(props: {children?: React.ReactNode; warn?: boolean; title?: string}) {
  return (
    <View
      style={{
        borderWidth: props.warn ? 4 : 2,
        borderColor: ink,
        borderRadius: 6,
        padding: space * 1.5,
        marginVertical: space,
      }}>
      {props.title ? <Text style={[styles.text, styles.bold]}>{props.title}</Text> : null}
      {typeof props.children === 'string' ? <Text style={styles.text}>{props.children}</Text> : props.children}
    </View>
  );
}

export function Pager(props: {page: number; pages: number; onPage: (page: number) => void}) {
  if (props.pages <= 1) {
    return null;
  }
  return (
    <View style={[styles.row, {justifyContent: 'space-between', padding: space}]}>
      <Button label="< Previous" compact disabled={props.page <= 0} onPress={() => props.onPage(props.page - 1)} />
      <Text style={styles.text}>
        {props.page + 1} / {props.pages}
      </Text>
      <Button
        label="Next >"
        compact
        disabled={props.page >= props.pages - 1}
        onPress={() => props.onPage(props.page + 1)}
      />
    </View>
  );
}

/**
 * A list shown a screenful at a time. Flipping pages suits e-ink far better
 * than scrolling, which smears.
 */
export function PagedList<Item>(props: {
  items: Item[];
  rowHeight: number;
  renderRow: (item: Item, index: number) => React.ReactNode;
  empty?: React.ReactNode;
  /** Changing this value returns the list to its first page. */
  resetKey?: string;
}) {
  const [height, setHeight] = useState(0);
  const [page, setPage] = useState(0);
  useEffect(() => {
    setPage(0);
  }, [props.resetKey]);
  const onLayout = (event: LayoutChangeEvent) => {
    const h = Math.round(event.nativeEvent.layout.height);
    if (Math.abs(h - height) > 4) {
      setHeight(h);
    }
  };
  const pagerHeight = 64;
  const fits = Math.max(1, Math.floor((height - pagerHeight) / props.rowHeight));
  const perPage = props.items.length * props.rowHeight <= height ? Math.max(1, props.items.length) : fits;
  const pages = Math.max(1, Math.ceil(props.items.length / perPage));
  const current = Math.min(page, pages - 1);
  const shown = height > 0 ? props.items.slice(current * perPage, current * perPage + perPage) : [];
  return (
    <View style={styles.fill} onLayout={onLayout}>
      {props.items.length === 0 ? (
        <View style={styles.pad}>{props.empty}</View>
      ) : (
        <>
          <View style={{flex: 1, overflow: 'hidden'}}>
            {shown.map((item, i) => (
              <View key={current * perPage + i} style={{height: props.rowHeight, overflow: 'hidden'}}>
                {props.renderRow(item, current * perPage + i)}
              </View>
            ))}
          </View>
          <Pager page={current} pages={pages} onPage={setPage} />
        </>
      )}
    </View>
  );
}

/** "today 09:05", "yesterday 18:30" or "2026-12-20 18:30". */
export function when(ms: number, now: Date): string {
  const d = new Date(ms);
  const pad = (n: number) => (n < 10 ? '0' + n : String(n));
  const time = pad(d.getHours()) + ':' + pad(d.getMinutes());
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) {
    return 'today ' + time;
  }
  if (diff === 1) {
    return 'yesterday ' + time;
  }
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + time;
}

/** "1 file", "3 files". */
export function plural(n: number, word: string): string {
  return n + ' ' + word + (n === 1 ? '' : 's');
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) {
    return bytes + ' B';
  }
  if (bytes < 1024 * 1024) {
    return Math.round(bytes / 1024) + ' KB';
  }
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}
