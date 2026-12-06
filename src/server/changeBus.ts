import { EventEmitter } from 'events';

/** Broadcasts real-time revision and session revocation events across server modules without circular imports. */
export const changeBus = new EventEmitter();
changeBus.setMaxListeners(0);
