import React, {useState} from 'react';
import {Text, View} from 'react-native';
import {useApp} from '../context';
import {Button, PagedList, Screen, T} from '../kit';
import {space, styles} from '../theme';

/** What the plugin did lately, newest first. */
export function Log() {
  const {session, nav} = useApp();
  const [version, setVersion] = useState(0);
  const lines = session.log.all().reverse();
  return (
    <Screen
      title="Log"
      onBack={nav.back}
      scroll={false}
      right={
        <Button
          label="Clear"
          compact
          disabled={lines.length === 0}
          onPress={() => {
            session.log.clear().then(
              () => setVersion(version + 1),
              () => setVersion(version + 1),
            );
          }}
        />
      }>
      <PagedList
        items={lines}
        rowHeight={66}
        resetKey={String(version)}
        empty={<T>Nothing has been logged yet.</T>}
        renderRow={line => (
          <View style={{flex: 1, justifyContent: 'center', paddingHorizontal: space * 1.5}}>
            <Text numberOfLines={3} style={styles.mono}>
              {line}
            </Text>
            <View style={[styles.hairline, {position: 'absolute', left: 0, right: 0, bottom: 0}]} />
          </View>
        )}
      />
    </Screen>
  );
}
