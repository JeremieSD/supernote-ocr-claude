/**
 * The wrapper around the Supernote plugin SDK, run against a stand-in for
 * `sn-plugin-lib` that answers the way the SDK's own source describes:
 * `{success, result, error}` for API calls, a number for permissions
 * (0 not allowed, 1 this time only, 2 always; -1 when the question is closed).
 */

import {PluginCommAPI, PluginDocAPI, PluginFileAPI, PluginManager, PluginNoteAPI} from 'sn-plugin-lib';
import * as supernote from '../../src/platform/supernote';

jest.mock('sn-plugin-lib', () => {
  const group = (names: string[]) => {
    const out: Record<string, jest.Mock> = {};
    for (const name of names) {
      out[name] = jest.fn();
    }
    return out;
  };
  return {
    __esModule: true,
    PluginManager: group(['hasPermission', 'requestPermission', 'closePluginView', 'getPluginDirPath']),
    PluginCommAPI: group([
      'getCurrentFilePath',
      'getCurrentPageNum',
      'getLassoElements',
      'recognizeElements',
      'recycleElement',
      'cancelRecognize',
      'getPageDisplaySize',
    ]),
    PluginFileAPI: group([
      'getPageSize',
      'getNoteTotalPageNum',
      'generateNotePng',
      'getElements',
      'getTitles',
      'getKeyWords',
      'openFile',
    ]),
    PluginNoteAPI: group(['getLassoText', 'saveCurrentNote']),
    PluginDocAPI: group(['getLastSelectedText']),
  };
});

const manager = PluginManager as unknown as Record<string, jest.Mock>;
const comm = PluginCommAPI as unknown as Record<string, jest.Mock>;
const file = PluginFileAPI as unknown as Record<string, jest.Mock>;
const note = PluginNoteAPI as unknown as Record<string, jest.Mock>;
const doc = PluginDocAPI as unknown as Record<string, jest.Mock>;

const ok = (result: unknown) => Promise.resolve({success: true, result});
const failed = (code: number, message: string) => Promise.resolve({success: false, error: {code, message}});

const READ = 'plugin.permission.FILE:READ';
const WRITE = 'plugin.permission.FILE:WRITE';
const DELETE = 'plugin.permission.FILE:DELETE';
const INTERNET = 'plugin.permission.INTERNET';

/** Makes the device answer permission questions from a table. */
function permissions(held: Record<string, number>, answers: Record<string, number> = {}) {
  manager.hasPermission.mockImplementation(async (name: string) => held[name] ?? 0);
  manager.requestPermission.mockImplementation(async (name: string) => {
    const answer = answers[name] ?? 0;
    if (answer > 0) {
      held[name] = answer;
    }
    return answer;
  });
}

beforeEach(() => {
  jest.resetAllMocks();
});

describe('permissions', () => {
  it('counts "always" and "this time only" as allowed, each of the three kinds of file access', async () => {
    permissions({[READ]: 2, [WRITE]: 2, [DELETE]: 2, [INTERNET]: 1});
    expect(await supernote.hasPermission('files')).toBe(true);
    expect(await supernote.hasPermission('internet')).toBe(true);
    expect(manager.hasPermission.mock.calls.map(call => call[0])).toEqual([READ, WRITE, DELETE, INTERNET]);

    permissions({[READ]: 1, [WRITE]: 2, [DELETE]: 1});
    expect(await supernote.hasPermission('files')).toBe(true);
    expect(await supernote.hasPermission('internet')).toBe(false);

    permissions({[READ]: 2, [WRITE]: 2, [DELETE]: 0});
    expect(await supernote.hasPermission('files')).toBe(false);
  });

  it('has nothing to ask on system software from before plugin permissions', async () => {
    manager.hasPermission.mockImplementation(() => {
      throw new TypeError('NativePluginManager.hasPermission is not a function');
    });
    expect(await supernote.hasPermission('files')).toBe(true);
  });

  it('asks only for what is missing and takes either kind of yes', async () => {
    const held = {[READ]: 2, [WRITE]: 0, [DELETE]: 0};
    permissions(held, {[WRITE]: 2, [DELETE]: 1});
    expect(await supernote.requestPermission('files')).toBe(true);
    expect(manager.requestPermission.mock.calls.map(call => call[0])).toEqual([WRITE, DELETE]);
    expect(manager.requestPermission.mock.calls[0][1]).toMatch(/keeps a copy of your vault/);
    expect(await supernote.hasPermission('files')).toBe(true);

    // Already allowed for good: no question at all.
    manager.requestPermission.mockClear();
    expect(await supernote.requestPermission('files')).toBe(true);
    expect(manager.requestPermission).not.toHaveBeenCalled();
  });

  it('takes "no", a closed question and a failing question for a no, and stops asking', async () => {
    for (const answer of [0, -1]) {
      permissions({}, {[READ]: answer, [WRITE]: 2, [DELETE]: 2});
      manager.requestPermission.mockClear();
      expect(await supernote.requestPermission('files')).toBe(false);
      expect(manager.requestPermission).toHaveBeenCalledTimes(1);
    }
    permissions({});
    manager.requestPermission.mockRejectedValue(new Error('no dialog'));
    expect(await supernote.requestPermission('internet')).toBe(false);
  });
});

describe('the open notebook', () => {
  it('reports the open file and page, or nothing', async () => {
    comm.getCurrentFilePath.mockReturnValue(ok('/storage/emulated/0/Note/Meeting.note'));
    comm.getCurrentPageNum.mockReturnValue(ok(4));
    expect(await supernote.currentFile()).toEqual({path: '/storage/emulated/0/Note/Meeting.note', page: 4});
    comm.getCurrentPageNum.mockReturnValue(failed(1, 'no page'));
    expect(await supernote.currentFile()).toEqual({path: '/storage/emulated/0/Note/Meeting.note', page: 0});
    comm.getCurrentFilePath.mockReturnValue(ok(''));
    expect(await supernote.currentFile()).toBeNull();
    comm.getCurrentFilePath.mockReturnValue(failed(1, 'nothing open'));
    expect(await supernote.currentFile()).toBeNull();
  });

  it('does not take "not saved" for saved', async () => {
    note.saveCurrentNote.mockReturnValue(ok(true));
    await expect(supernote.saveCurrentNote()).resolves.toBeUndefined();
    note.saveCurrentNote.mockReturnValue(ok(false));
    await expect(supernote.saveCurrentNote()).rejects.toThrow('The notebook could not be saved');
    note.saveCurrentNote.mockReturnValue(failed(1501, 'denied'));
    await expect(supernote.saveCurrentNote()).rejects.toMatchObject({
      code: 'permission',
      message: 'Saving the notebook was not allowed. Allow file access for this plugin and try again.',
    });
    note.saveCurrentNote.mockReturnValue(Promise.reject(new Error('bridge is gone')));
    await expect(supernote.saveCurrentNote()).rejects.toThrow('Saving the notebook failed: bridge is gone');
  });

  it('reads a lasso selection: handwriting through recognition, typed text as it is', async () => {
    const recycle = jest.fn();
    comm.getCurrentFilePath.mockReturnValue(ok('/storage/emulated/0/Note/Meeting.note'));
    comm.getCurrentPageNum.mockReturnValue(ok(1));
    file.getPageSize.mockReturnValue(ok({width: 1404, height: 1872}));
    comm.getLassoElements.mockReturnValue(
      ok([
        {uuid: 'a', type: 0, recycle},
        {uuid: 'b', type: 200, recycle},
      ]),
    );
    comm.recognizeElements.mockReturnValue(ok('  Call the nursery\r\n'));
    expect(await supernote.lassoText()).toBe('Call the nursery');
    // Only what can hold text is sent to recognition, with the size of the page it is on.
    expect(comm.recognizeElements.mock.calls[0][0].map((element: {uuid: string}) => element.uuid)).toEqual(['a']);
    expect(comm.recognizeElements.mock.calls[0][1]).toEqual({width: 1404, height: 1872});
    expect(file.getPageSize).toHaveBeenCalledWith('/storage/emulated/0/Note/Meeting.note', 1);
    expect(recycle).toHaveBeenCalledTimes(2);
    expect(note.getLassoText).not.toHaveBeenCalled();

    // Recognition finds nothing: typed text boxes are read directly.
    comm.recognizeElements.mockReturnValue(ok(''));
    note.getLassoText.mockReturnValue(ok([{textContentFull: 'typed '}, {textContentFull: null}, {}]));
    expect(await supernote.lassoText()).toBe('typed');
    // The page size as displayed is a deprecated call and is not used.
    expect(comm.getPageDisplaySize).not.toHaveBeenCalled();
  });

  it('says so when the selection may not be read', async () => {
    comm.getLassoElements.mockReturnValue(failed(1503, 'no read permission'));
    note.getLassoText.mockReturnValue(failed(1503, 'no read permission'));
    await expect(supernote.lassoText()).rejects.toMatchObject({
      code: 'permission',
      message: 'Reading the selection was not allowed. Allow file access for this plugin and try again.',
    });
    // An empty selection is not an error.
    comm.getLassoElements.mockReturnValue(ok([]));
    note.getLassoText.mockReturnValue(ok(null));
    expect(await supernote.lassoText()).toBe('');
  });

  it('reads the text selected in a document and opens files in the device viewer', async () => {
    doc.getLastSelectedText.mockReturnValue(ok(' A line from a book \n'));
    expect(await supernote.selectedText()).toBe('A line from a book');
    file.openFile.mockReturnValue(ok(true));
    expect(await supernote.openNatively('/storage/emulated/0/Document/Book.pdf')).toBe(true);
    expect(file.openFile).toHaveBeenCalledWith('/storage/emulated/0/Document/Book.pdf', -1);
    file.openFile.mockReturnValue(ok(false));
    expect(await supernote.openNatively('/x.pdf')).toBe(false);
  });

  it('finds the private folder of the plugin, or does without', async () => {
    manager.getPluginDirPath.mockResolvedValue('/data/user/0/host/plugins/ObsidianBridge/');
    expect(await supernote.pluginDir()).toBe('/data/user/0/host/plugins/ObsidianBridge');
    manager.getPluginDirPath.mockResolvedValue('');
    expect(await supernote.pluginDir()).toBeNull();
    manager.getPluginDirPath.mockRejectedValue(new Error('old system'));
    expect(await supernote.pluginDir()).toBeNull();
  });
});

describe('notebooks', () => {
  const NOTE = '/storage/emulated/0/Note/Meeting.note';
  const notes = new supernote.SupernoteNotes();

  it('counts pages and draws them, and does not take "not drawn" for drawn', async () => {
    file.getNoteTotalPageNum.mockReturnValue(ok(3));
    expect(await notes.pageCount(NOTE)).toBe(3);
    file.getNoteTotalPageNum.mockReturnValue(ok(null));
    await expect(notes.pageCount(NOTE)).rejects.toThrow('The notebook could not be read');
    file.getNoteTotalPageNum.mockReturnValue(failed(1217, 'locked'));
    await expect(notes.pageCount(NOTE)).rejects.toThrow('locked with a password');

    file.generateNotePng.mockReturnValue(ok(true));
    await notes.renderPage(NOTE, 1, '/tmp/p.png', 2);
    expect(file.generateNotePng).toHaveBeenCalledWith({
      notePath: NOTE,
      page: 1,
      times: 2,
      pngPath: '/tmp/p.png',
      type: 1,
    });
    file.generateNotePng.mockReturnValue(ok(false));
    await expect(notes.renderPage(NOTE, 1, '/tmp/p.png', 1)).rejects.toThrow('Page 2 could not be drawn');
  });

  it('recognises the handwriting of a page and the headings marked as titles', async () => {
    const recycle = jest.fn();
    file.getElements.mockReturnValue(
      ok([
        {uuid: 'a', type: 0, numInPage: 0, recycle},
        {uuid: 'b', type: 0, numInPage: 1, recycle},
        {uuid: 'c', type: 200, numInPage: 2, recycle},
      ]),
    );
    file.getPageSize.mockReturnValue(ok({width: 1404, height: 1872}));
    comm.recognizeElements.mockImplementation((elements: Array<{uuid: string}>) =>
      ok(elements.length === 2 ? 'Agenda\r\n- budget\n' : '  Agenda  '),
    );
    file.getTitles.mockReturnValue(ok([{controlTrailNums: [0], Y: 10}]));
    expect(await notes.recognisePage(NOTE, 0)).toEqual({text: 'Agenda\n- budget', titles: ['Agenda']});
    expect(file.getElements).toHaveBeenCalledWith(0, NOTE);
    expect(recycle).toHaveBeenCalledTimes(3);

    // Titles are a nicety: without them the text still comes through.
    file.getTitles.mockReturnValue(failed(1, 'no titles'));
    expect(await notes.recognisePage(NOTE, 0)).toEqual({text: 'Agenda\n- budget', titles: []});

    // A page without handwriting is not sent to recognition at all.
    comm.recognizeElements.mockClear();
    file.getElements.mockReturnValue(ok([{uuid: 'c', type: 200, recycle}]));
    expect(await notes.recognisePage(NOTE, 1)).toEqual({text: '', titles: []});
    file.getElements.mockReturnValue(ok(null));
    expect(await notes.recognisePage(NOTE, 1)).toEqual({text: '', titles: []});
    expect(comm.recognizeElements).not.toHaveBeenCalled();
  });

  it('passes on why a page could not be recognised, and still frees what it loaded', async () => {
    const recycle = jest.fn();
    file.getElements.mockReturnValue(
      ok([
        {uuid: 'a', type: 0, recycle},
        {uuid: 'b', type: 0},
      ]),
    );
    file.getPageSize.mockReturnValue(ok({width: 1404, height: 1872}));
    comm.recognizeElements.mockReturnValue(
      failed(116, 'When first using handwriting recognition, please connect to Wi-Fi to activate it.'),
    );
    await expect(notes.recognisePage(NOTE, 0)).rejects.toThrow(
      'Recognising the handwriting failed: When first using handwriting recognition, please connect to Wi-Fi to activate it. (code 116)',
    );
    expect(recycle).toHaveBeenCalledTimes(1);
    expect(comm.recycleElement).toHaveBeenCalledWith('b');

    file.getElements.mockReturnValue(failed(1503, 'no read permission'));
    await expect(notes.recognisePage(NOTE, 0)).rejects.toMatchObject({code: 'permission'});
  });

  it('reads keywords and can stop a recognition', async () => {
    file.getKeyWords.mockReturnValue(ok([{keyword: ' budget '}, {keyword: ''}, {}]));
    expect(await notes.keywords(NOTE, 2)).toEqual(['budget']);
    expect(file.getKeyWords).toHaveBeenCalledWith(NOTE, [0, 1]);
    file.getKeyWords.mockClear();
    expect(await notes.keywords(NOTE, 0)).toEqual([]);
    expect(file.getKeyWords).not.toHaveBeenCalled();
    comm.cancelRecognize.mockResolvedValue(undefined);
    await notes.cancelRecognition();
    expect(comm.cancelRecognize).toHaveBeenCalledTimes(1);
  });
});
