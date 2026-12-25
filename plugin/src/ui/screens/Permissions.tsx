import React, {useState} from 'react';
import {Button, Gap, Notice, Screen, T} from '../kit';

/**
 * Shown when the plugin may not use the device's storage: the first time, and
 * (`again`) when access that was given for one time only has ended.
 */
export function Permissions(props: {onAllow: () => Promise<boolean>; onClose: () => void; again?: boolean}) {
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState(false);
  const ask = async () => {
    setAsking(true);
    let granted = false;
    try {
      granted = await props.onAllow();
    } catch {
      granted = false;
    }
    setAsking(false);
    setRefused(!granted);
  };
  return (
    <Screen title="Claude & Obsidian" right={<Button label="Close" compact onPress={props.onClose} />}>
      <T bold style={{fontSize: 22}}>
        {props.again ? 'Allow access to your files again' : 'Allow access to your files'}
      </T>
      <Gap size={1} />
      {props.again ? (
        <T>
          File access was allowed for one time only, and that ended when the plugin was closed. Nothing is lost: allow
          it again and you are back where you were.
        </T>
      ) : (
        <T>
          This plugin reads the question you lasso and writes the answer on the page. It also keeps a copy of your
          Obsidian vault in the Document folder and turns notebooks into notes. For that it needs to read, write and
          delete files on this Supernote.
        </T>
      )}
      <Gap size={1} />
      <T>The device asks three times (read, write, delete). Choose "Always allow" and you will not be asked again.</T>
      <Gap />
      <Button
        label={asking ? 'Waiting for your answer...' : 'Allow file access'}
        kind="primary"
        disabled={asking}
        onPress={ask}
        testID="allow-files"
      />
      {refused ? (
        <Notice warn title="Access was not given">
          Without it the plugin cannot do anything. Tap the button to be asked again, or allow it in the device settings
          where plugins are managed.
        </Notice>
      ) : null}
    </Screen>
  );
}
