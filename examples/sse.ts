import { createFeed, record } from './live.js';

type Notice = { id: number; text: string };

function isNotice(value: unknown): value is Notice {
  return record(value) && typeof value.id === 'number' && typeof value.text === 'string';
}

export const { query: noticesQuery, $view: $notices } = createFeed<Notice[]>(
  '/api/notices',
  [],
  (value): value is Notice[] => Array.isArray(value) && value.every(isNotice),
  ({ event, notice, id }) => {
    if (event === 'created' && isNotice(notice)) {
      return (rows) => [notice, ...rows.filter((row) => row.id !== notice.id)];
    }
    if (event === 'deleted' && typeof id === 'number') {
      return (rows) => rows.filter((row) => row.id !== id);
    }
  },
  (after, receive) => {
    const source = new EventSource('/api/notices/stream?after=' + after);
    source.onmessage = (event) => receive(event.data);
    return () => {
      source.onmessage = null;
      source.close();
    };
  },
);
