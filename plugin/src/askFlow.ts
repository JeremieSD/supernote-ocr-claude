import type {Answer} from './native';
import type {Selection} from './notebook';
import {placeAnswer, type Placement} from './placement';
import {toPlainText} from './plainText';

export type AskState =
  | {step: 'reading'}
  | {step: 'thinking'}
  | {step: 'needsKey'}
  | {step: 'failed'; message: string}
  /** The answer is shown here because it isn't on the page. */
  | {step: 'answer'; text: string; note: string; retryPlacement?: Placement}
  | {step: 'done'};

/** Everything the flow needs from the device, so that tests can replace it. */
export type AskDevice = {
  hasKey(): Promise<boolean>;
  requirePermissions(): Promise<void>;
  readSelection(): Promise<Selection>;
  ask(image: string): Promise<Answer>;
  measureText(text: string, fontSize: number, width: number): Promise<number>;
  isStillOpen(selection: Selection): Promise<boolean>;
  insert(text: string, place: Placement): Promise<void>;
};

/**
 * Answers the lassoed question on its page. Once there is an answer it is
 * never lost: if it can't go on the page, the last state holds its text.
 */
export async function runAsk(
  device: AskDevice,
  update: (state: AskState) => void,
  isCancelled: () => boolean,
): Promise<void> {
  const show = (state: AskState) => {
    if (!isCancelled()) {
      update(state);
    }
  };

  let selection: Selection;
  let answer: Answer;
  try {
    show({step: 'reading'});
    if (!(await device.hasKey())) {
      return show({step: 'needsKey'});
    }
    await device.requirePermissions();
    selection = await device.readSelection();
    if (isCancelled()) {
      return;
    }
    show({step: 'thinking'});
    answer = await device.ask(selection.image);
  } catch (error) {
    return show({step: 'failed', message: messageOf(error)});
  }
  if (isCancelled()) {
    return;
  }

  const text = toPlainText(answer.text);
  if (answer.stopReason === 'refusal') {
    const reason = answer.refusal ? ` (${answer.refusal})` : '';
    return show({
      step: 'failed',
      message: `The model declined to answer${reason}. Another model may.`,
    });
  }
  if (!text) {
    return show({step: 'failed', message: 'The model sent an empty answer.'});
  }
  if (answer.stopReason === 'max_tokens') {
    return show({
      step: 'answer',
      text,
      note: 'The answer was cut off, so it was not put on the page.',
    });
  }

  let place: Placement | undefined;
  try {
    place = await placeAnswer(
      selection.pageSize,
      selection.rect,
      selection.occupied,
      (fontSize, width) => device.measureText(text, fontSize, width),
    );
    if (!(await device.isStillOpen(selection))) {
      return show({
        step: 'answer',
        text,
        note: 'Another page is open now, so the answer was not put on it.',
      });
    }
    if (isCancelled()) {
      return;
    }
    if (place.overlaps) {
      return show({
        step: 'answer',
        text,
        note: 'There is not enough blank space below your question.',
        retryPlacement: place,
      });
    }
    await device.insert(text, place);
    show({step: 'done'});
  } catch (error) {
    show({
      step: 'answer',
      text,
      note: messageOf(error),
      retryPlacement: place,
    });
  }
}

export const messageOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : String(error);
