import { createContext, useContext, useSyncExternalStore } from 'react';
import type { SessionController, Snapshot } from './controller';

export const SessionContext = createContext<SessionController | null>(null);

export function useController(): SessionController {
  const controller = useContext(SessionContext);
  if (!controller) throw new Error('SessionContext missing');
  return controller;
}

export function useSession(): Snapshot {
  const controller = useController();
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot);
}
