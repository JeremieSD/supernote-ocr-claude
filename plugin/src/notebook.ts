import {
  PluginCommAPI,
  PluginFileAPI,
  PluginManager,
  PluginNoteAPI,
} from 'sn-plugin-lib';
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
  if ((await PluginManager.hasPermission(permission)) > 0) {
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
  requirePermission(PERMISSIONS.readNotes, 'Read the API key file.');

export async function readSelection(imagePath: string): Promise<Selection> {
  const rect = await host<Rect>(
    'read the selection',
    PluginCommAPI.getLassoRect(),
  );
  await host(
    'take a picture of the selection',
    PluginCommAPI.generateLassoPreview(imagePath),
  );
  const {notePath, page} = await currentPage();
  const pageSize = await host<Size>(
    'read the page size',
    PluginFileAPI.getPageSize(notePath, page),
  );
  const occupied = await readOccupied(notePath, page);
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
}

export const closePlugin = () => PluginManager.closePluginView();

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

async function readOccupied(notePath: string, page: number): Promise<Rect[]> {
  const elements = await host<PageElement[]>(
    'read the page',
    PluginFileAPI.getElements(page, notePath) as Promise<unknown>,
  );
  return (elements ?? []).flatMap(element => {
    const bounds = elementBounds(element);
    // Elements hold memory in the notebook app until they are released.
    element.recycle?.()?.catch(() => undefined);
    return bounds ? [bounds] : [];
  });
}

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
