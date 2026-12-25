/** Finds blank space on the page for the answer. All values are page pixels. */

export type Rect = {left: number; top: number; right: number; bottom: number};
export type Size = {width: number; height: number};
export type Placement = {rect: Rect; fontSize: number; overlaps: boolean};

type CountLines = (fontSize: number, width: number) => Promise<number>;

/** Tried in order, as a share of the page width (40, 34 and 28 px on a Manta). */
const FONT_SHARES = [40 / 1920, 34 / 1920, 28 / 1920];
const MARGIN_SHARE = 0.05;
const GAP_SHARE = 0.012;
/**
 * The notebook refits a text box when it is moved: the font size becomes the
 * box height divided by this and the number of lines. A box of exactly that
 * height keeps the size we chose. (Measured by SuperHubOne on a Manta.)
 */
const LINE_HEIGHT = 5 / 3;
/** Counts lines a little narrower, in case the notebook wraps earlier. */
const WRAP_SHARE = 0.97;

/**
 * Puts the answer in the first blank band below the selection that is tall
 * enough, with smaller text if needed. When there is none, the result covers
 * the space right below the selection and has `overlaps` set.
 */
export async function placeAnswer(
  page: Size,
  selection: Rect,
  occupied: Rect[],
  countLines: CountLines,
): Promise<Placement> {
  const margin = Math.round(page.width * MARGIN_SHARE);
  const gap = Math.round(page.width * GAP_SHARE);
  const left = margin;
  const right = page.width - margin;
  const pageBottom = page.height - margin;
  const start = clamp(selection.bottom + gap, margin, pageBottom);

  const bands = blankBands(start, pageBottom, occupied, gap);
  let fontSize = 0;
  let height = 0;
  for (const share of FONT_SHARES) {
    fontSize = Math.round(page.width * share);
    const lines = await countLines(fontSize, (right - left) * WRAP_SHARE);
    height = Math.ceil(lines * fontSize * LINE_HEIGHT);
    const band = bands.find(b => b.bottom - b.top >= height);
    if (band) {
      const {top} = band;
      return {
        rect: {left, top, right, bottom: top + height},
        fontSize,
        overlaps: false,
      };
    }
  }

  const top = clamp(pageBottom - height, margin, start);
  const bottom = Math.min(top + height, pageBottom);
  return {rect: {left, top, right, bottom}, fontSize, overlaps: true};
}

/** Vertical bands between `from` and `to` that no element reaches into. */
function blankBands(from: number, to: number, occupied: Rect[], gap: number) {
  const bands: {top: number; bottom: number}[] = [];
  let top = from;
  const below = occupied
    .filter(r => r.bottom > from && r.top < to)
    .sort((a, b) => a.top - b.top);
  for (const r of below) {
    if (r.top - gap > top) {
      bands.push({top, bottom: r.top - gap});
    }
    top = Math.max(top, r.bottom + gap);
  }
  if (to > top) {
    bands.push({top, bottom: to});
  }
  return bands;
}

const clamp = (value: number, min: number, max: number) =>
  Math.round(Math.max(min, Math.min(max, value)));
