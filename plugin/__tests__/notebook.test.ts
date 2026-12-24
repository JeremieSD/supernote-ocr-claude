import {elementBounds} from '../src/notebook';

jest.mock('sn-plugin-lib', () => ({}));

test.each([
  ['text box', {textBox: {textRect: {left: 1, top: 2, right: 3, bottom: 4}}}],
  ['picture', {picture: {rect: {left: 1, top: 2, right: 3, bottom: 4}}}],
  ['link', {link: {X: 1, Y: 2, width: 2, height: 2}}],
  ['title', {title: {X: 1, Y: 2, width: 2, height: 2}}],
  [
    'line',
    {
      geometry: {
        points: [
          {x: 3, y: 3},
          {x: 1, y: 2},
        ],
      },
    },
  ],
  [
    'handwriting',
    {
      recognizeResult: {
        up_left_point_x: 1,
        up_left_point_y: 2,
        down_right_point_x: 3,
        down_right_point_y: 4,
      },
    },
  ],
])('finds the bounds of a %s', (_, element) => {
  expect(elementBounds(element)).toEqual({
    left: 1,
    top: 2,
    right: 3,
    bottom: 4,
  });
});

test('finds the bounds of a circle', () => {
  const geometry = {
    ellipseCenterPoint: {x: 50, y: 60},
    ellipseMajorAxisRadius: 10,
  };
  expect(elementBounds({geometry})).toEqual({
    left: 40,
    top: 50,
    right: 60,
    bottom: 70,
  });
});

test('has no bounds for an element without a position', () => {
  const zero = {
    up_left_point_x: 0,
    up_left_point_y: 0,
    down_right_point_x: 0,
    down_right_point_y: 0,
  };
  expect(elementBounds({recognizeResult: zero})).toBeNull();
  expect(elementBounds({})).toBeNull();
});
