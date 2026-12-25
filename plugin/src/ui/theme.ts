/**
 * Looks for an e-ink screen: black on white, no greys that would dither, no
 * animation, generous touch targets, and borders and weight instead of
 * colour to show structure.
 */

import {StyleSheet} from 'react-native';

export const ink = '#000000';
export const paper = '#ffffff';
/** Used sparingly, for separators only. */
export const faint = '#9a9a9a';

export const space = 8;
export const touch = 56;

export const font = {
  small: 15,
  body: 18,
  large: 23,
  title: 29,
};

export const styles = StyleSheet.create({
  fill: {flex: 1, backgroundColor: paper},
  row: {flexDirection: 'row', alignItems: 'center'},
  text: {color: ink, fontSize: font.body, lineHeight: 26},
  small: {color: ink, fontSize: font.small, lineHeight: 21},
  bold: {fontWeight: 'bold'},
  title: {fontFamily: 'serif', color: ink, fontSize: font.title, fontWeight: 'bold'},
  heading: {
    fontFamily: 'serif',
    color: ink,
    fontSize: font.large,
    fontWeight: 'bold',
    marginTop: space * 2,
    marginBottom: space,
  },
  mono: {fontFamily: 'monospace', color: ink, fontSize: font.small, lineHeight: 20},
  rule: {height: 1, backgroundColor: ink},
  hairline: {height: 1, backgroundColor: faint},
  pad: {padding: space * 2},
});
