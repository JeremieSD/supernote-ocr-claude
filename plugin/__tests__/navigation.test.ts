import {currentScreen, openFromButton} from '../src/navigation';

test('one tap that is reported twice opens the screen once', () => {
  expect(openFromButton('ask', 10_000)).toBe(true);
  const {visit} = currentScreen();
  expect(openFromButton('ask', 10_050)).toBe(false);
  expect(currentScreen()).toEqual({name: 'ask', visit});

  expect(openFromButton('settings', 10_100)).toBe(true);
  expect(openFromButton('ask', 20_000)).toBe(true);
  expect(currentScreen().visit).toBe(visit + 2);
});
