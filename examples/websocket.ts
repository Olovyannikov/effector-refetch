import { createEvent, createStore, scopeBind } from 'effector';
import { createFeed, record } from './live.js';

type Prices = Record<string, number>;
function isPrices(value: unknown): value is Prices {
  return record(value) && Object.values(value).every(Number.isFinite);
}

const connectionChanged = createEvent<boolean>();
export const $connected = createStore(false, { serialize: 'ignore' }).on(
  connectionChanged,
  (_, value) => value,
);

export const { query: pricesQuery, $view: $prices } = createFeed<Prices>(
  '/api/prices',
  {},
  isPrices,
  ({ type, payload }) => {
    if (type === 'snapshot' && isPrices(payload)) return () => payload;
    if (type === 'tick' && record(payload)) {
      const { symbol, value } = payload;
      if (typeof symbol === 'string' && typeof value === 'number' && Number.isFinite(value)) {
        return (prices) => ({ ...prices, [symbol]: value });
      }
    }
  },
  (after, receive) => {
    const setConnected = scopeBind(connectionChanged, { safe: true });
    const socket = new WebSocket('wss://example.com/prices?after=' + after);
    socket.onopen = () => setConnected(true);
    socket.onclose = () => setConnected(false);
    socket.onmessage = (event) => receive(event.data);
    return () => {
      socket.onopen = socket.onclose = socket.onmessage = null;
      socket.close();
      setConnected(false);
    };
  },
);
