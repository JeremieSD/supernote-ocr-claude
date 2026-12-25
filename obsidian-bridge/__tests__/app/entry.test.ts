import {announce, resetEntries, samePress, subscribe, type Entry} from '../../src/app/entry';

beforeEach(() => {
  resetEntries();
});

describe('how the plugin is entered', () => {
  it('keeps a button press until somebody listens, but not a mere "came to the front"', () => {
    announce({kind: 'resume'});
    announce({kind: 'settings'});
    announce({kind: 'resume'});
    const seen: Entry[] = [];
    const stop = subscribe(entry => seen.push(entry));
    expect(seen).toEqual([{kind: 'settings'}]);

    announce({kind: 'home'});
    announce({kind: 'resume'});
    expect(seen.map(entry => entry.kind)).toEqual(['settings', 'home', 'resume']);

    stop();
    announce({kind: 'home'});
    expect(seen).toHaveLength(3);
    // The press made meanwhile waits for the next listener.
    const later: Entry[] = [];
    subscribe(entry => later.push(entry));
    expect(later).toEqual([{kind: 'home'}]);
  });

  it('takes several reports of one tap for one tap', () => {
    const t = 1_000_000;
    expect(samePress(200, t)).toBe(false);
    // Pressed, released, clicked: reported one after the other.
    expect(samePress(200, t + 40)).toBe(true);
    expect(samePress(200, t + 300)).toBe(true);
    // Another button, or the same one a moment later, is a new tap.
    expect(samePress(100, t + 350)).toBe(false);
    expect(samePress(200, t + 400)).toBe(false);
    expect(samePress(200, t + 1400)).toBe(false);
    // A clock that jumps back does not swallow a tap.
    expect(samePress(200, t)).toBe(false);
    // Nothing is remembered across a restart of the tests' world.
    resetEntries();
    expect(samePress(200, t + 10)).toBe(false);
  });
});
