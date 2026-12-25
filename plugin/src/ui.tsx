import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';

/** Black on white and no animation, for e-ink. */

export function Button(props: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
}): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{disabled: !!props.disabled}}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.button,
        props.primary && styles.filled,
        props.disabled && styles.disabled,
      ]}>
      <Text style={[styles.buttonText, props.primary && styles.filledText]}>
        {props.label}
      </Text>
    </Pressable>
  );
}

export function Option(props: {
  label: string;
  selected: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{checked: props.selected}}
      onPress={props.onPress}
      style={styles.option}>
      <View style={styles.radio}>
        {props.selected && <View style={styles.radioDot} />}
      </View>
      <Text style={styles.body}>{props.label}</Text>
    </Pressable>
  );
}

export const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: '#ffffff', padding: 32},
  title: {
    fontFamily: 'serif',
    fontSize: 32,
    fontWeight: '700',
    color: '#000000',
  },
  rule: {borderTopWidth: 1, borderColor: '#000000', marginTop: 16},
  heading: {
    fontFamily: 'serif',
    fontSize: 24,
    fontWeight: '700',
    color: '#000000',
    marginTop: 32,
    marginBottom: 8,
  },
  body: {fontSize: 20, lineHeight: 29, color: '#000000', flexShrink: 1},
  gapAbove: {marginTop: 12},
  center: {flex: 1, justifyContent: 'center', alignItems: 'center'},
  scroll: {flex: 1, marginVertical: 20},
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 12},
  spread: {justifyContent: 'space-between'},
  button: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 20,
    borderWidth: 2,
    borderColor: '#000000',
    borderRadius: 8,
    backgroundColor: '#ffffff',
  },
  buttonText: {fontSize: 18, fontWeight: '600', color: '#000000'},
  filled: {backgroundColor: '#000000'},
  filledText: {color: '#ffffff'},
  disabled: {opacity: 0.4},
  option: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  radio: {
    width: 24,
    height: 24,
    borderWidth: 2,
    borderColor: '#000000',
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#000000',
  },
  input: {
    minHeight: 48,
    borderWidth: 2,
    borderColor: '#000000',
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 18,
    color: '#000000',
    marginBottom: 12,
  },
});
