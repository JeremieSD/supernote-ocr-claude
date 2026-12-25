import React from 'react';
import {Text} from 'react-native';
import {IMPORT_FILE_NAME} from '../../core/config';
import {useApp} from '../context';
import {Gap, Heading, Screen, T} from '../kit';
import {styles} from '../theme';

export function Help() {
  const {session, device, nav} = useApp();
  const s = session.settings;
  return (
    <Screen title="Help" onBack={nav.back}>
      <T>Ask a question by writing it in a notebook, and keep your Obsidian vault and this Supernote in sync.</T>

      <Heading>What you can do</Heading>
      <T>
        <T bold>Ask Claude </T>
        answers on the page. Write a question, lasso it together with the notes it is about, and choose "Ask Claude".
        Only a picture of the lassoed part is sent to the AI provider you chose. The question and answer are also kept
        in your vault, unless you turn that off in Settings.
      </T>
      <Gap size={1} />
      <T>
        <T bold>Sync </T>
        brings new and changed notes from the vault to the device and sends your changes back. Run it when you have
        Wi-Fi; nothing syncs by itself.
      </T>
      <Gap size={1} />
      <T>
        <T bold>Browse the vault </T>
        to read notes, follow [[links]] and tick tasks. PDFs, e-books and notebooks open in the Supernote's own apps.
      </T>
      <Gap size={1} />
      <T>
        <T bold>Quick capture </T>
        adds a line to your inbox note or today's daily note. In a notebook, lasso some handwriting and choose "To
        Obsidian"; in a document, select text and choose "To Obsidian".
      </T>
      <Gap size={1} />
      <T>
        <T bold>Handwriting to Obsidian </T>
        turns a notebook into a note with a picture of every page and the recognised text, so your handwriting can be
        found and linked in Obsidian.
      </T>

      <Heading>Setting up with a computer (WebDAV)</Heading>
      <T>On the computer that holds the vault, with rclone installed, run:</T>
      <Text style={styles.mono} selectable>
        {'rclone serve webdav /path/to/vault --addr :8080 --user me --pass secret --dir-cache-time 1s'}
      </Text>
      <T>
        Then enter http://(the computer's IP address):8080/ with that user name and password under Settings, "Where the
        vault lives". Both devices must be on the same Wi-Fi. A NAS or Nextcloud with WebDAV works the same way.
      </T>

      <Heading>Setting up with GitHub</Heading>
      <T>
        Keep the vault in a private repository (for example with the Obsidian Git plugin) and enter the owner,
        repository and a fine-grained access token with "Contents: read and write" for that repository.
      </T>

      <Heading>Entering settings without typing</Heading>
      <T>
        {'Copy a file called ' +
          IMPORT_FILE_NAME +
          ' to the Document folder over USB and import it under Settings. Settings can also write an empty one for you to fill in.'}
      </T>

      <Heading>Where things are</Heading>
      <T small>{'Vault on this device: ' + s.vaultPath}</T>
      <T small>{'Removed files: ' + s.vaultPath + '/.trash'}</T>
      <T small>{'Settings and log: ' + device.paths.dataDir}</T>
      <T small>
        {'Exported notebooks: ' +
          (s.export.folder || '(top of the vault)') +
          ', page images in ' +
          s.export.attachments}
      </T>

      <Heading>If something goes wrong</Heading>
      <T>
        A note changed in both places is never overwritten: both versions are kept and the one from this device gets
        "(conflict ...)" in its name. Files a sync removes go to the trash first. Settings, Maintenance shows the log.
      </T>
    </Screen>
  );
}
