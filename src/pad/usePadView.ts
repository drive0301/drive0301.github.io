import { useSyncExternalStore } from 'react';
import type { PadSession, PadView } from './padSession';

const EMPTY_VIEW: PadView = { live: false, language: 'plain', chars: 0, remoteEditAt: 0, remoteCursor: null, version: 0 };
const noop = () => () => {};
const empty = () => EMPTY_VIEW;

/** The pad's state for React (an empty, ended view when there is no pad). */
export function usePadView(pad: PadSession | null): PadView {
  return useSyncExternalStore(pad ? pad.subscribe : noop, pad ? pad.getView : empty);
}
