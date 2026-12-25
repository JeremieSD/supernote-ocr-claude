import {PluginCommAPI, PluginFileAPI, PluginManager} from 'sn-plugin-lib';
import {elementBounds, readSelection, requireInternet} from '../../src/platform/askNotebook';

jest.mock('sn-plugin-lib', () => ({
  PluginManager: {hasPermission: jest.fn(), requestPermission: jest.fn()},
  PluginCommAPI: {},
  PluginFileAPI: {},
}));

const has = jest.mocked(PluginManager.hasPermission);
const request = jest.mocked(PluginManager.requestPermission);

test.each([1, 2])('does not ask again for permission %i', async granted => {
  request.mockClear();
  has.mockResolvedValue(granted);
  await requireInternet();
  expect(request).not.toHaveBeenCalled();
});

test('asks for a missing permission and accepts only a yes', async () => {
  has.mockResolvedValue(0);
  for (const yes of [1, 2]) {
    request.mockResolvedValue(yes);
    await requireInternet();
  }
  for (const no of [0, -1]) {
    request.mockResolvedValue(no);
    await expect(requireInternet()).rejects.toThrow('Permission needed');
  }
});

test('goes on when the firmware has no permissions', async () => {
  has.mockRejectedValue(new Error('not supported'));
  await expect(requireInternet()).resolves.toBeUndefined();
});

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

describe('reading a selection', () => {
  const ok = (result: unknown) => jest.fn(async () => ({success: true, result}));
  const no = jest.fn(async () => ({success: false}));
  const ink = {
    up_left_point_x: 100,
    up_left_point_y: 200,
    down_right_point_x: 300,
    down_right_point_y: 400,
  };
  const box = {left: 100, top: 200, right: 300, bottom: 400};
  const doubled = {left: 200, top: 400, right: 600, bottom: 800};

  beforeEach(() => {
    Object.assign(PluginCommAPI, {
      getLassoRect: ok(box),
      generateLassoPreview: ok(true),
      getCurrentFilePath: ok('/a.note'),
      getCurrentPageNum: ok(0),
      getPageDisplaySize: ok({width: 960, height: 1280}),
      saveStickerByLasso: ok(true),
      getStickerSize: ok({width: 3136, height: 100}),
      generateStickerThumbnail: ok(true),
    });
    Object.assign(PluginFileAPI, {
      getPageSize: ok({width: 1920, height: 2560}),
      getElements: ok([{recognizeResult: ink}, {textBox: {textRect: box}}]),
    });
  });

  test("scales another model's handwriting to the page", async () => {
    const {occupied, rect} = await readSelection('/p.png');
    expect(rect).toEqual(box);
    // For the text box it isn't known which of the two is right.
    expect(occupied).toEqual([doubled, box, doubled]);
  });

  test('falls back to a sticker for the picture', async () => {
    Object.assign(PluginCommAPI, {generateLassoPreview: no});
    await readSelection('/p.png');
    expect(PluginCommAPI.generateStickerThumbnail).toHaveBeenCalledWith('/p.png.sticker', '/p.png', {
      width: 1568,
      height: 50,
    });
  });

  test('fails when no picture can be made', async () => {
    Object.assign(PluginCommAPI, {
      generateLassoPreview: no,
      saveStickerByLasso: no,
    });
    await expect(readSelection('/p.png')).rejects.toThrow('take a picture');
  });
});
