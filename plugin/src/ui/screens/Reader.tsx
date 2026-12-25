import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Linking, ScrollView, Text, View, type NativeScrollEvent, type NativeSyntheticEvent} from 'react-native';
import {TEXT_SCALES} from '../../core/config';
import type {VaultIndex} from '../../core/markdown/links';
import {findAnchor, outlineOf, parseMarkdown} from '../../core/markdown/parse';
import {basename, stripExt} from '../../core/paths';
import {errorMessage} from '../../core/sync/types';
import {useApp} from '../context';
import {Button, Notice, PagedList, Row, Screen, T} from '../kit';
import {Properties, TopBlock, VaultImage, type MarkdownActions} from '../Markdown';
import {openVaultPath} from '../open';
import {font, space, styles} from '../theme';

/** Blocks drawn at first; more are added as the reader gets near the end. */
const CHUNK = 120;

interface Message {
  text: string;
  url?: string;
}

export function Reader(props: {path: string; anchor?: string}) {
  const app = useApp();
  const {session, device, nav} = app;
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState<VaultIndex | null>(null);
  const [limit, setLimit] = useState(CHUNK);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [position, setPosition] = useState({page: 1, pages: 1});
  const scroll = useRef<ScrollView>(null);
  const offsets = useRef<Record<number, number>>({});
  const metrics = useRef({y: 0, viewport: 0, content: 0});
  const pendingJump = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    setSource(null);
    setError(null);
    setLimit(CHUNK);
    setOutlineOpen(false);
    setMessage(null);
    offsets.current = {};
    metrics.current.y = 0;
    session
      .readNote(props.path)
      .then(text => alive && setSource(text))
      .catch(e => alive && setError(errorMessage(e)));
    session
      .vaultIndex()
      .then(found => alive && setIndex(found))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [session, props.path]);

  const doc = useMemo(() => (source === null ? null : parseMarkdown(source)), [source]);
  const outline = useMemo(() => (doc ? outlineOf(doc) : []), [doc]);
  const size = Math.round(font.body * session.settings.reader.textScale);

  const tryJump = useCallback(() => {
    const block = pendingJump.current;
    if (block === null) {
      return;
    }
    const y = offsets.current[block];
    if (y !== undefined) {
      pendingJump.current = null;
      metrics.current.y = Math.max(0, y - space);
      scroll.current?.scrollTo({y: metrics.current.y, animated: false});
    }
  }, []);

  const jumpTo = useCallback(
    (block: number) => {
      pendingJump.current = block;
      setLimit(current => (block >= current ? block + CHUNK : current));
      tryJump();
    },
    [tryJump],
  );

  // A link such as [[Note#Heading]] opens the note at that heading.
  useEffect(() => {
    if (doc && props.anchor) {
      const block = findAnchor(doc, props.anchor, source ?? undefined);
      if (block >= 0) {
        jumpTo(block);
      }
    }
  }, [doc, props.anchor, source, jumpTo]);

  // The handlers change with the note; the object given to the blocks must
  // not, or every block would be redrawn on each scroll.
  const handlers = useRef<MarkdownActions>({
    onLink: () => undefined,
    onToggleTask: () => undefined,
    imageUri: () => null,
  });
  handlers.current = {
    onLink: link => {
      setMessage(null);
      if (link.kind === 'external') {
        setMessage({text: 'Web link: ' + link.target, url: link.target});
        return;
      }
      if (link.target.length === 0) {
        if (doc && link.anchor) {
          const block = findAnchor(doc, link.anchor, source ?? undefined);
          if (block >= 0) {
            jumpTo(block);
          } else {
            setMessage({text: 'This note has no heading called "' + link.anchor + '".'});
          }
        }
        return;
      }
      const target = index ? index.resolve(link.target, props.path) : null;
      if (!target) {
        setMessage({text: '"' + link.target + '" is not in the vault on this device.'});
        return;
      }
      openVaultPath(app, target, link.anchor || undefined).then(problem => {
        if (problem) {
          setMessage({text: problem});
        }
      });
    },
    onToggleTask: line => {
      if (source === null) {
        return;
      }
      session
        .toggleTask(props.path, line, source)
        .then(async next => {
          if (next === null) {
            // The file changed underneath (a sync, perhaps): show what is there now.
            setSource(await session.readNote(props.path));
            setMessage({text: 'The note had changed, so it was reloaded. Tap the task again.'});
          } else {
            setSource(next);
          }
        })
        .catch(e => setMessage({text: 'Could not save the note: ' + errorMessage(e)}));
    },
    imageUri: target => {
      const found = index ? index.resolve(target, props.path) : null;
      return found ? device.fileUri(session.abs(found)) : null;
    },
  };
  const actions = useMemo<MarkdownActions>(
    () => ({
      onLink: link => handlers.current.onLink(link),
      onToggleTask: line => handlers.current.onToggleTask(line),
      imageUri: target => handlers.current.imageUri(target),
    }),
    [],
  );

  const total = doc ? doc.blocks.length : 0;

  const updatePosition = useCallback(() => {
    const m = metrics.current;
    if (m.viewport <= 0) {
      return;
    }
    const pages = Math.max(1, Math.ceil(m.content / m.viewport));
    const page = Math.min(pages, Math.floor((m.y + m.viewport * 0.5) / m.viewport) + 1);
    setPosition(current => (current.page === page && current.pages === pages ? current : {page, pages}));
  }, []);

  const growIfNearEnd = useCallback(() => {
    const m = metrics.current;
    if (m.y + m.viewport * 2 >= m.content) {
      setLimit(current => (current < total ? current + CHUNK : current));
    }
  }, [total]);

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    metrics.current.y = event.nativeEvent.contentOffset.y;
    metrics.current.content = event.nativeEvent.contentSize.height;
    updatePosition();
    growIfNearEnd();
  };

  const flip = (direction: 1 | -1) => {
    const m = metrics.current;
    const step = Math.max(80, m.viewport - Math.round(size * 2.5));
    const max = Math.max(0, m.content - m.viewport);
    const y = Math.max(0, Math.min(max, m.y + direction * step));
    m.y = y;
    scroll.current?.scrollTo({y, animated: false});
    updatePosition();
    growIfNearEnd();
  };

  const resize = (direction: 1 | -1) => {
    const current = session.settings.reader.textScale;
    let at = 0;
    TEXT_SCALES.forEach((scale, i) => {
      if (Math.abs(scale - current) < Math.abs(TEXT_SCALES[at] - current)) {
        at = i;
      }
    });
    const next = TEXT_SCALES[Math.max(0, Math.min(TEXT_SCALES.length - 1, at + direction))];
    if (next !== current) {
      session
        .saveSettings({...session.settings, reader: {...session.settings.reader, textScale: next}})
        .then(() => app.changed())
        .catch(() => undefined);
    }
  };

  const title = stripExt(basename(props.path));
  const footer = (
    <View style={[styles.row, {justifyContent: 'space-between'}]}>
      <Button label="Contents" compact disabled={outline.length === 0} onPress={() => setOutlineOpen(!outlineOpen)} />
      <View style={styles.row}>
        <Button label="A-" compact onPress={() => resize(-1)} />
        <View style={{width: space}} />
        <Button label="A+" compact onPress={() => resize(1)} />
      </View>
      <T small>
        {position.page} / {position.pages}
      </T>
      <View style={styles.row}>
        <Button label="Up" compact onPress={() => flip(-1)} testID="page-up" />
        <View style={{width: space}} />
        <Button label="Down" compact kind="primary" onPress={() => flip(1)} testID="page-down" />
      </View>
    </View>
  );

  if (error) {
    return (
      <Screen title={title} onBack={nav.back}>
        <Notice warn title="This note could not be opened">
          {error}
        </Notice>
      </Screen>
    );
  }
  if (!doc) {
    return (
      <Screen title={title} onBack={nav.back}>
        <T>Opening...</T>
      </Screen>
    );
  }
  if (outlineOpen) {
    return (
      <Screen title="Contents" onBack={() => setOutlineOpen(false)} scroll={false}>
        <PagedList
          items={outline}
          rowHeight={62}
          renderRow={entry => (
            <Row
              title={'   '.repeat(Math.max(0, entry.level - 1)) + (entry.text || '(untitled)')}
              bold={entry.level <= 1}
              onPress={() => {
                setOutlineOpen(false);
                jumpTo(entry.block);
              }}
            />
          )}
        />
      </Screen>
    );
  }
  return (
    <Screen title={title} onBack={nav.back} scroll={false} footer={footer}>
      {message ? (
        <View style={{paddingHorizontal: space * 2}}>
          <Notice>
            <T>{message.text}</T>
            <View style={[styles.row, {marginTop: space}]}>
              {message.url ? (
                <Button
                  label="Open in browser"
                  compact
                  onPress={() => {
                    const url = message.url as string;
                    Linking.openURL(url).catch(() => setMessage({text: 'The browser could not be opened for ' + url}));
                  }}
                />
              ) : null}
              <View style={{width: space}} />
              <Button label="OK" compact onPress={() => setMessage(null)} />
            </View>
          </Notice>
        </View>
      ) : null}
      <ScrollView
        ref={scroll}
        style={styles.fill}
        contentContainerStyle={{padding: space * 2.5, paddingBottom: space * 8}}
        scrollEventThrottle={100}
        onScroll={onScroll}
        onLayout={event => {
          metrics.current.viewport = event.nativeEvent.layout.height;
          updatePosition();
        }}
        onContentSizeChange={(_w, h) => {
          metrics.current.content = h;
          updatePosition();
          tryJump();
        }}>
        {doc.properties ? <Properties properties={doc.properties} size={size} /> : null}
        {total === 0 ? <Text style={styles.text}>This note is empty.</Text> : null}
        {doc.blocks.slice(0, limit).map((block, i) => (
          <View
            key={i}
            onLayout={event => {
              offsets.current[i] = event.nativeEvent.layout.y;
              if (pendingJump.current === i) {
                tryJump();
              }
            }}>
            <TopBlock block={block} size={size} actions={actions} epoch={index ? 1 : 0} />
          </View>
        ))}
        {limit < total ? (
          <Button
            label="Show more of this note"
            onPress={() => setLimit(limit + CHUNK)}
            style={{marginTop: space * 2}}
          />
        ) : null}
      </ScrollView>
    </Screen>
  );
}

export function ImageScreen(props: {path: string}) {
  const {session, device, nav} = useApp();
  return (
    <Screen title={basename(props.path)} onBack={nav.back}>
      <VaultImage uri={device.fileUri(session.abs(props.path))} label={basename(props.path)} />
    </Screen>
  );
}
