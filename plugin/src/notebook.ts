import {
  PluginCommAPI,
  PluginFileAPI,
  PluginManager,
  PluginNoteAPI,
} from 'sn-plugin-lib';
import {lockPen} from './native';
import type {Placement, Rect, Size} from './placement';

/** A lasso selection and the page it is on. */
export type Selection = {
  notePath: string;
  page: number;
  pageSize: Size;
  rect: Rect;
  occupied: Rect[];
  image: string;
};

const PERMISSIONS = {
  internet: 'plugin.permission.INTERNET',
  readNotes: 'plugin.permission.FILE:READ',
  writeNotes: 'plugin.permission.FILE:WRITE',
};

/** The notebook app can leave a call unanswered, mostly right after startup. */
const HOST_TIMEOUT_MS = 20_000;
const SETTLE_TIMEOUT_MS = 4_000;

/** Unwraps the SDK's {success, result, error} and gives up when it hangs. */
async function host<T>(what: string, call: Promise<unknown>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Couldn't ${what}: no reply from the notebook.`)),
      HOST_TIMEOUT_MS,
    );
  });
  try {
    const response = (await Promise.race([call, timeout])) as {
      success?: boolean;
      result?: T;
      error?: {code?: number; message?: string};
    } | null;
    if (!response?.success) {
      const {code, message} = response?.error ?? {};
      const detail = message || 'unknown error';
      throw new Error(
        `Couldn't ${what}: ${detail}${code == null ? '' : ` (${code})`}`,
      );
    }
    return response.result as T;
  } finally {
    clearTimeout(timer);
  }
}

async function requirePermission(permission: string, reason: string) {
  // 0 is no and -1 is dismissed; 1 is "this time" and 2 is "always".
  let current: number;
  try {
    current = await PluginManager.hasPermission(permission);
  } catch {
    // Firmware from before plugins needed permissions.
    return;
  }
  if (current > 0) {
    return;
  }
  const answer = await PluginManager.requestPermission(permission, reason);
  if (!(answer > 0)) {
    throw new Error(`Permission needed: ${reason}`);
  }
}

export async function requireAskPermissions() {
  await requirePermission(
    PERMISSIONS.internet,
    'Send the selection to the AI model you chose.',
  );
  await requirePermission(
    PERMISSIONS.readNotes,
    'Read the page to find your question and blank space.',
  );
  await requirePermission(
    PERMISSIONS.writeNotes,
    'Write the answer on the page.',
  );
}

export const requireInternet = () =>
  requirePermission(PERMISSIONS.internet, 'Check the API key.');

export const requireFileReading = () =>
  requirePermission(
    PERMISSIONS.readNotes,
    'Find your API key file or Obsidian vault.',
  );

export const requireFileWriting = () =>
  requirePermission(PERMISSIONS.writeNotes, 'Save answers to Obsidian.');

export async function readSelection(imagePath: string): Promise<Selection> {
  const rect = await host<Rect>(
    'read the selection',
    PluginCommAPI.getLassoRect(),
  );
  await takePicture(imagePath);
  const {notePath, page} = await currentPage();
  const pageSize = await host<Size>(
    'read the page size',
    PluginFileAPI.getPageSize(notePath, page),
  );
  const screenSize = await host<Size>(
    'read the screen size',
    PluginCommAPI.getPageDisplaySize(),
  ).catch(() => pageSize);
  const occupied = await readOccupied(
    notePath,
    page,
    pageSize.width / (screenSize?.width || pageSize.width),
  );
  return {notePath, page, pageSize, rect, occupied, image: imagePath};
}

export async function isStillOpen(selection: Selection): Promise<boolean> {
  const {notePath, page} = await currentPage();
  return notePath === selection.notePath && page === selection.page;
}

export async function insertAnswer(text: string, place: Placement) {
  // The selection frame would cover the answer. Leaving it is harmless.
  await PluginCommAPI.setLassoBoxState(2).catch(() => undefined);
  await host(
    'write on the page',
    PluginNoteAPI.insertText({
      textContentFull: text,
      textRect: place.rect,
      fontSize: place.fontSize,
      textAlign: 0,
      textBold: 0,
      textItalics: 0,
      textFrameWidthType: 0,
      textFrameStyle: 0,
      textEditable: 0,
    }),
  );
  await Promise.race([
    settleTextBox(text, place),
    new Promise(resolve => setTimeout(resolve, SETTLE_TIMEOUT_MS)),
  ]);
}

/**
 * A new text box is drawn at a default size until something changes it.
 * Writing the same box again is enough. Harmless when it doesn't work.
 */
async function settleTextBox(text: string, place: Placement) {
  let box: TextElement | null = null;
  try {
    const {notePath, page} = await currentPage();
    // The new box can only be read back after a save.
    await PluginNoteAPI.saveCurrentNote();
    box = await host<TextElement>(
      'read the answer back',
      PluginFileAPI.getLastElement(),
    );
    if (box?.textBox?.textContentFull !== text) {
      return;
    }
    const {rect: textRect, fontSize} = place;
    await host(
      'set the text size',
      PluginFileAPI.modifyElements(notePath, page, [
        {
          ...box,
          // New elements can say -1 here, which would be refused.
          pageNum: page,
          layerNum: box.layerNum ?? 0,
          textBox: {...box.textBox, textRect, fontSize, textFrameWidthType: 0},
        },
      ]),
    );
    await PluginNoteAPI.saveCurrentNote();
  } catch {
    // The answer is on the page; moving it by hand settles it too.
  } finally {
    release(box);
  }
}

type TextElement = PageElement & {
  layerNum?: number;
  textBox?: {textContentFull?: string | null; textRect?: Rect} | null;
};

/** Elements hold memory in the notebook app until they are released. */
const release = (element: PageElement | null) => {
  element?.recycle?.()?.catch(() => undefined);
};

export function closePlugin() {
  lockPen(false);
  return PluginManager.closePluginView();
}

const MAX_PICTURE_SIDE = 1568;

async function takePicture(imagePath: string) {
  const what = 'take a picture of the selection';
  try {
    await host(what, PluginCommAPI.generateLassoPreview(imagePath));
  } catch (error) {
    // The way other plugins do it: save the selection as a sticker first.
    const sticker = `${imagePath}.sticker`;
    try {
      await host(what, PluginCommAPI.saveStickerByLasso(sticker));
      const size = await host<Size>(
        what,
        PluginCommAPI.getStickerSize(sticker),
      );
      const scale = Math.min(
        1,
        MAX_PICTURE_SIDE / Math.max(size.width, size.height),
      );
      await host(
        what,
        PluginCommAPI.generateStickerThumbnail(sticker, imagePath, {
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
        }),
      );
    } catch {
      throw error;
    }
  }
}

async function currentPage(): Promise<{notePath: string; page: number}> {
  return {
    notePath: await host<string>(
      'find the open notebook',
      PluginCommAPI.getCurrentFilePath(),
    ),
    page: await host<number>(
      'find the open page',
      PluginCommAPI.getCurrentPageNum(),
    ),
  };
}

/** @param scale page pixels per screen pixel; not 1 for another model's notes */
async function readOccupied(
  notePath: string,
  page: number,
  scale: number,
): Promise<Rect[]> {
  const elements = await host<PageElement[]>(
    'read the page',
    PluginFileAPI.getElements(page, notePath) as Promise<unknown>,
  );
  return (elements ?? []).flatMap(element => {
    const bounds = elementBounds(element);
    release(element);
    if (!bounds) {
      return [];
    }
    const scaled = scaleRect(bounds, scale);
    // Handwriting is given in screen pixels. For the rest that is not known,
    // so when it matters both places are avoided.
    return scale === 1 || isInk(element) ? [scaled] : [bounds, scaled];
  });
}

const isInk = ({textBox, picture, link, title, geometry}: PageElement) =>
  !(textBox || picture || link || title || geometry);

const scaleRect = (r: Rect, scale: number): Rect => ({
  left: r.left * scale,
  top: r.top * scale,
  right: r.right * scale,
  bottom: r.bottom * scale,
});

type Box = {X: number; Y: number; width: number; height: number};

/** The parts of the SDK's Element that carry its position. */
export type PageElement = {
  textBox?: {textRect?: Rect} | null;
  picture?: {rect?: Rect} | null;
  link?: Box | null;
  title?: Box | null;
  geometry?: {
    points?: {x: number; y: number}[];
    ellipseCenterPoint?: {x: number; y: number} | null;
    ellipseMajorAxisRadius?: number;
  } | null;
  recognizeResult?: {
    up_left_point_x: number;
    up_left_point_y: number;
    down_right_point_x: number;
    down_right_point_y: number;
  } | null;
  recycle?: () => Promise<void> | undefined;
};

/** Page pixels covered by an element, or null when it doesn't say. */
export function elementBounds(element: PageElement): Rect | null {
  const {textBox, picture, geometry, recognizeResult: ink} = element;
  const box = element.link ?? element.title;
  const candidates: (Rect | null | undefined)[] = [
    textBox?.textRect,
    picture?.rect,
    box && {
      left: box.X,
      top: box.Y,
      right: box.X + box.width,
      bottom: box.Y + box.height,
    },
    geometry && geometryBounds(geometry),
    // Handwriting. (maxX and maxY exist too, but in the pen's own scale.)
    ink && {
      left: ink.up_left_point_x,
      top: ink.up_left_point_y,
      right: ink.down_right_point_x,
      bottom: ink.down_right_point_y,
    },
  ];
  return candidates.find((r): r is Rect => !!r && r.bottom > r.top) ?? null;
}

function geometryBounds(
  geometry: NonNullable<PageElement['geometry']>,
): Rect | null {
  const center = geometry.ellipseCenterPoint;
  const radius = geometry.ellipseMajorAxisRadius ?? 0;
  if (center && radius > 0) {
    return {
      left: center.x - radius,
      top: center.y - radius,
      right: center.x + radius,
      bottom: center.y + radius,
    };
  }
  const points = geometry.points ?? [];
  if (points.length === 0) {
    return null;
  }
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    // A horizontal line has no height of its own.
    bottom: Math.max(...ys) + 1,
  };
}
