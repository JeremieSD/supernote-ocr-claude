/**
 * Draws a parsed note. Everything is plain black-on-white text: weight,
 * size, indentation and frames carry the structure.
 */

import React, {useEffect, useState} from 'react';
import {Image, Pressable, ScrollView, Text, View, type TextStyle} from 'react-native';
import {isImagePath} from '../core/markdown/links';
import type {Block, Inline, Property} from '../core/markdown/parse';
import {Box} from './kit';
import {faint, ink, paper, space} from './theme';

export interface MarkdownActions {
  /** A link or an embedded note was tapped. */
  onLink(link: {kind: 'wiki' | 'internal' | 'external'; target: string; anchor: string}): void;
  /** The checkbox of the task on this source line was tapped. */
  onToggleTask(line: number): void;
  /** Where an embedded image can be loaded from, or null if it is not in the vault. */
  imageUri(target: string): string | null;
}

interface Look {
  /** Body text size. */
  size: number;
  actions: MarkdownActions;
}

function base(look: Look): TextStyle {
  return {color: ink, fontSize: look.size, lineHeight: Math.round(look.size * 1.5)};
}

function renderInlines(nodes: Inline[], look: Look, keyPrefix: string): React.ReactNode[] {
  return nodes.map((node, i) => {
    const key = keyPrefix + i;
    switch (node.type) {
      case 'text':
        return node.text;
      case 'break':
        return '\n';
      case 'strong':
        return (
          <Text key={key} style={{fontWeight: 'bold'}}>
            {renderInlines(node.children, look, key + '.')}
          </Text>
        );
      case 'em':
        return (
          <Text key={key} style={{fontStyle: 'italic'}}>
            {renderInlines(node.children, look, key + '.')}
          </Text>
        );
      case 'strike':
        return (
          <Text key={key} style={{textDecorationLine: 'line-through'}}>
            {renderInlines(node.children, look, key + '.')}
          </Text>
        );
      case 'highlight':
        // Inverted: the one "colour" an e-ink screen shows crisply.
        return (
          <Text key={key} style={{backgroundColor: ink, color: paper}}>
            {renderInlines(node.children, look, key + '.')}
          </Text>
        );
      case 'code':
        return (
          <Text key={key} style={{fontFamily: 'monospace', fontSize: Math.round(look.size * 0.9)}}>
            {node.text}
          </Text>
        );
      case 'tag':
        return (
          <Text key={key} style={{fontWeight: 'bold'}}>
            {'#' + node.tag}
          </Text>
        );
      case 'footnote':
        return (
          <Text key={key} style={{fontSize: Math.round(look.size * 0.75), fontWeight: 'bold'}}>
            {'[' + node.id + ']'}
          </Text>
        );
      case 'link':
        return (
          <Text
            key={key}
            accessibilityRole="link"
            onPress={() => look.actions.onLink({kind: node.kind, target: node.target, anchor: node.anchor})}
            style={{textDecorationLine: 'underline', fontWeight: node.kind === 'external' ? 'normal' : 'bold'}}>
            {renderInlines(node.children, look, key + '.')}
          </Text>
        );
      case 'embed': {
        const label = node.alt || node.target + (node.anchor ? ' > ' + node.anchor : '');
        return (
          <Text
            key={key}
            accessibilityRole="link"
            onPress={() => look.actions.onLink({kind: node.kind, target: node.target, anchor: node.anchor})}
            style={{textDecorationLine: 'underline'}}>
            {(isImagePath(node.target) ? 'Image: ' : 'Embedded: ') + label}
          </Text>
        );
      }
      default:
        return null;
    }
  });
}

/** An image from the vault, shown at the width of the page. */
export function VaultImage(props: {uri: string; label: string}) {
  const [ratio, setRatio] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setRatio(null);
    setFailed(false);
    Image.getSize(
      props.uri,
      (width, height) => {
        if (alive && width > 0 && height > 0) {
          setRatio(width / height);
        }
      },
      () => {
        if (alive) {
          setFailed(true);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [props.uri]);
  if (failed) {
    return <Text style={{color: ink, fontSize: 15}}>{'(Image could not be shown: ' + props.label + ')'}</Text>;
  }
  return (
    <Image
      accessibilityLabel={props.label}
      source={{uri: props.uri}}
      resizeMode="contain"
      resizeMethod="resize"
      fadeDuration={0}
      onError={() => setFailed(true)}
      style={{width: '100%', aspectRatio: ratio ?? 1.4, borderWidth: 1, borderColor: faint, backgroundColor: paper}}
    />
  );
}

/** A paragraph that is nothing but one embedded image is drawn as that image. */
function soleImage(inlines: Inline[]): Extract<Inline, {type: 'embed'}> | null {
  const real = inlines.filter(node => !(node.type === 'text' && node.text.trim() === '') && node.type !== 'break');
  if (real.length === 1 && real[0].type === 'embed' && isImagePath(real[0].target)) {
    return real[0];
  }
  return null;
}

const HEADING_SCALE = [1.7, 1.45, 1.25, 1.12, 1, 1];

function BlockView({block, look}: {block: Block; look: Look}): React.JSX.Element | null {
  const text = base(look);
  switch (block.type) {
    case 'heading': {
      const size = Math.round(look.size * HEADING_SCALE[Math.min(6, Math.max(1, block.level)) - 1]);
      return (
        <View style={{marginTop: space * (block.level <= 2 ? 2.5 : 1.5), marginBottom: space}}>
          <Text
            accessibilityRole="header"
            style={{color: ink, fontSize: size, lineHeight: Math.round(size * 1.3), fontWeight: 'bold'}}>
            {renderInlines(block.inlines, look, 'h')}
          </Text>
          {block.level <= 2 ? (
            <View style={{height: block.level === 1 ? 2 : 1, backgroundColor: ink, marginTop: 4}} />
          ) : null}
        </View>
      );
    }
    case 'paragraph': {
      const image = soleImage(block.inlines);
      if (image) {
        const uri = look.actions.imageUri(image.target);
        if (uri) {
          return (
            <View style={{marginVertical: space}}>
              <VaultImage uri={uri} label={image.alt || image.target} />
            </View>
          );
        }
        return <Text style={[text, {marginVertical: space / 2}]}>{'(Image not found: ' + image.target + ')'}</Text>;
      }
      return <Text style={[text, {marginVertical: space / 2}]}>{renderInlines(block.inlines, look, 'p')}</Text>;
    }
    case 'item': {
      const indent = Math.min(block.depth, 6) * space * 2.5;
      const gutter = Math.round(look.size * 1.7);
      return (
        <View style={{flexDirection: 'row', marginLeft: indent, marginVertical: 2}}>
          {block.marker === 'task' ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{checked: block.checked}}
              accessibilityLabel="Task"
              hitSlop={10}
              onPress={() => look.actions.onToggleTask(block.line)}
              style={{width: gutter + 8, paddingTop: 2}}>
              <Box checked={block.checked} size={Math.round(look.size * 1.25)} />
            </Pressable>
          ) : (
            <Text style={[text, {width: gutter, fontWeight: 'bold'}]}>
              {block.marker === 'number' ? block.number + '.' : '-'}
            </Text>
          )}
          <Text
            style={[
              text,
              {flex: 1},
              block.marker === 'task' && block.checked ? {textDecorationLine: 'line-through'} : null,
            ]}>
            {renderInlines(block.inlines, look, 'i')}
          </Text>
        </View>
      );
    }
    case 'code':
      return (
        <ScrollView
          horizontal
          style={{borderWidth: 1, borderColor: ink, borderRadius: 4, marginVertical: space}}
          contentContainerStyle={{padding: space}}>
          <Text
            style={{
              fontFamily: 'monospace',
              color: ink,
              fontSize: Math.round(look.size * 0.85),
              lineHeight: Math.round(look.size * 1.3),
            }}>
            {block.text}
          </Text>
        </ScrollView>
      );
    case 'quote':
      return (
        <View style={{borderLeftWidth: 4, borderLeftColor: ink, paddingLeft: space * 1.5, marginVertical: space}}>
          <Blocks blocks={block.blocks} look={look} />
        </View>
      );
    case 'callout':
      return (
        <View style={{borderWidth: 2, borderColor: ink, borderRadius: 6, padding: space * 1.5, marginVertical: space}}>
          <Text style={[text, {fontWeight: 'bold'}]}>
            {block.title.length > 0
              ? renderInlines(block.title, look, 'c')
              : block.kind.charAt(0).toUpperCase() + block.kind.slice(1)}
          </Text>
          <Blocks blocks={block.blocks} look={look} />
        </View>
      );
    case 'table': {
      const cell = (inlines: Inline[], key: string, header: boolean, column: number) => (
        <View
          key={key}
          style={{
            width: 190,
            padding: space,
            borderRightWidth: 1,
            borderBottomWidth: 1,
            borderColor: ink,
          }}>
          <Text
            style={[
              text,
              {fontSize: Math.round(look.size * 0.9), textAlign: block.align[column] ?? 'left'},
              header ? {fontWeight: 'bold'} : null,
            ]}>
            {renderInlines(inlines, look, key)}
          </Text>
        </View>
      );
      return (
        <ScrollView horizontal style={{marginVertical: space}}>
          <View style={{borderTopWidth: 1, borderLeftWidth: 1, borderColor: ink}}>
            <View style={{flexDirection: 'row'}}>{block.header.map((c, i) => cell(c, 'th' + i, true, i))}</View>
            {block.rows.map((row, r) => (
              <View key={'r' + r} style={{flexDirection: 'row'}}>
                {row.map((c, i) => cell(c, 'r' + r + 'c' + i, false, i))}
              </View>
            ))}
          </View>
        </ScrollView>
      );
    }
    case 'rule':
      return <View style={{height: 2, backgroundColor: ink, marginVertical: space * 2}} />;
    case 'footnote':
      return (
        <Text style={[text, {fontSize: Math.round(look.size * 0.85), marginVertical: 2}]}>
          <Text style={{fontWeight: 'bold'}}>{'[' + block.id + '] '}</Text>
          {renderInlines(block.inlines, look, 'f')}
        </Text>
      );
    default:
      return null;
  }
}

function Blocks({blocks, look}: {blocks: Block[]; look: Look}) {
  return (
    <>
      {blocks.map((block, i) => (
        <BlockView key={i} block={block} look={look} />
      ))}
    </>
  );
}

/** One top-level block. Memoised: scrolling must not redraw the whole note. */
export const TopBlock = React.memo(function TopBlock(props: {
  block: Block;
  size: number;
  actions: MarkdownActions;
  /** Change this to have the block drawn again, e.g. once its images can be found. */
  epoch: number;
}) {
  return <BlockView block={props.block} look={{size: props.size, actions: props.actions}} />;
});

/** The note's properties (front matter), shown as a small table. */
export function Properties(props: {properties: Property[]; size: number}) {
  if (props.properties.length === 0) {
    return null;
  }
  const size = Math.round(props.size * 0.85);
  return (
    <View style={{borderWidth: 1, borderColor: ink, borderRadius: 4, padding: space, marginBottom: space}}>
      {props.properties.map((property, i) => (
        <Text key={i} style={{color: ink, fontSize: size, lineHeight: Math.round(size * 1.45)}}>
          <Text style={{fontWeight: 'bold'}}>{property.key + ': '}</Text>
          {property.value}
        </Text>
      ))}
    </View>
  );
}
